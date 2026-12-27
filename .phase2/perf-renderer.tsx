import React from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import {Toaster} from 'react-hot-toast'
import POSPage from '../src/pages/pos/POSPage'
import {useAuthStore} from '../src/store/authStore'
import {useCartStore} from '../src/store/cartStore'
import '../src/index.css'

const fixture=await window.api.auth.whoami()
useAuthStore.setState({user:fixture.data,isLoading:false})
createRoot(document.getElementById('root')!).render(<MemoryRouter><div style={{height:'100vh'}}><POSPage/><Toaster/></div></MemoryRouter>)
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
const frames=()=>new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Hidden renderer frame timeout')),2500);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve()}))})
async function until(check:()=>boolean,timeout=10000){const start=performance.now();while(!check()){if(performance.now()-start>timeout)throw new Error('UI fixture timed out');await pause(5)}}
const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!
function type(input:HTMLInputElement,text:string,burst=false){
  input.focus();setter.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))
  let value=''
  for(const key of text){
    if(burst)input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}))
    value+=key;setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))
  }
}
function stats(values:number[]){const sorted=[...values].sort((a,b)=>a-b);return {samples:values.length,p50_ms:sorted[Math.floor(sorted.length*.5)],p95_ms:sorted[Math.ceil(sorted.length*.95)-1],max_ms:sorted.at(-1),raw_ms:values}}
;(window as any).__perf={
  async ready(){await until(()=>document.querySelectorAll('.pos-product-card').length>0);await frames();return performance.now()},
  async run(){
    const input=document.querySelector<HTMLInputElement>('input[data-pos-search="true"]')!
    if(!input)throw new Error('POS search input missing')
    const scan:number[]=[],search:number[]=[]
    for(let index=1;index<=30;index++){
      ;(window as any).__perfProgress='scan '+index
      const before=useCartStore.getState().items.length,start=performance.now()
      type(input,String(6000000000000+index),true)
      // Allow React to install the final buffer before the scanner Enter suffix.
      await pause(0)
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
      await until(()=>useCartStore.getState().items.length===before+1)
      await frames();scan.push(performance.now()-start)
    }
    const firstScan=scan.shift()!
    for(let index=1;index<=20;index++){
      ;(window as any).__perfProgress='search '+index
      const name=`Benchmark item ${String(index).padStart(6,'0')}`,start=performance.now()
      type(input,name)
      await until(()=>Array.from(document.querySelectorAll('.pos-search-row,.pos-search-row-focused')).some(row=>row.textContent?.includes(name)))
      await frames();search.push(performance.now()-start)
      setter.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));await pause(10)
    }
    return {first_scan_to_cart_ms:firstScan,warm_scan_to_cart:stats(scan),name_search_including_60ms_debounce:stats(search),
      renderer_heap_bytes:(performance as any).memory?.usedJSHeapSize,cart_lines:useCartStore.getState().items.length,
      rendered_grid_cards:document.querySelectorAll('.pos-product-card').length}
  }
}
