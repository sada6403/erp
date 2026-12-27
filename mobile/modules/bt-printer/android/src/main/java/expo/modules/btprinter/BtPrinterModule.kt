package expo.modules.btprinter

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothManager
import android.content.Context
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

/**
 * Receipt printing over Bluetooth Classic (SPP / RFCOMM) to an already-paired thermal printer.
 * Two calls only: list the paired devices, and send bytes to one of them. It never scans, pairs or changes Bluetooth settings.
 * The JS side asks for the BLUETOOTH_CONNECT permission (Android 12+) before calling.
 */
class BtPrinterModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun adapter(): BluetoothAdapter? =
    (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

  @SuppressLint("MissingPermission") // granted by the JS caller first; a SecurityException is reported as NO_PERMISSION below
  override fun definition() = ModuleDefinition {
    Name("BtPrinter")

    AsyncFunction("pairedDevices") {
      val a = adapter() ?: throw CodedException("NO_BLUETOOTH", "This phone has no Bluetooth", null)
      if (!a.isEnabled) throw CodedException("BLUETOOTH_OFF", "Bluetooth is turned off", null)
      try {
        a.bondedDevices.map { d ->
          mapOf(
            "name" to (d.name ?: ""),
            "address" to d.address,
            // IMAGING (printers) lets the app prefer a printer over e.g. a headset
            "isPrinter" to (d.bluetoothClass?.majorDeviceClass == BluetoothClass.Device.Major.IMAGING)
          )
        }
      } catch (e: SecurityException) {
        throw CodedException("NO_PERMISSION", "Bluetooth permission was not granted", e)
      }
    }

    AsyncFunction("send") { address: String, base64: String ->
      val a = adapter() ?: throw CodedException("NO_BLUETOOTH", "This phone has no Bluetooth", null)
      if (!a.isEnabled) throw CodedException("BLUETOOTH_OFF", "Bluetooth is turned off", null)
      val bytes = Base64.decode(base64, Base64.DEFAULT)
      try {
        val device = a.bondedDevices.firstOrNull { it.address == address }
          ?: throw CodedException("NOT_PAIRED", "That printer is not paired with this phone", null)
        // a printer must already be paired: we only ever open a socket to a bonded device
        val socket = device.createRfcommSocketToServiceRecord(SPP)
        try {
          // An active discovery (started by another app) slows connect(). isDiscovering / cancelDiscovery need BLUETOOTH_SCAN on Android 12+,
          // which this app deliberately does NOT hold (it never scans). Unguarded, every print on Android 12+ threw SecurityException and was
          // reported as "permission denied" although BLUETOOTH_CONNECT was granted.
          try { if (a.isDiscovering) a.cancelDiscovery() } catch (_: SecurityException) { /* no scan permission: just connect */ }
          socket.connect()
          val out = socket.outputStream
          var i = 0
          while (i < bytes.size) { // small chunks: cheap printers have tiny buffers
            val n = minOf(CHUNK, bytes.size - i)
            out.write(bytes, i, n); out.flush()
            i += n
            Thread.sleep(PAUSE_MS)
          }
          Thread.sleep(FINISH_MS) // let the printer drain its buffer before the link closes
        } finally {
          try { socket.close() } catch (_: Exception) { }
        }
      } catch (e: SecurityException) {
        throw CodedException("NO_PERMISSION", "Bluetooth permission was not granted", e)
      } catch (e: CodedException) {
        throw e
      } catch (e: Exception) {
        throw CodedException("PRINT_FAILED", e.message ?: "Could not reach the printer", e)
      }
    }
  }

  companion object {
    private val SPP: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private const val CHUNK = 512
    private const val PAUSE_MS = 20L
    private const val FINISH_MS = 400L
  }
}
