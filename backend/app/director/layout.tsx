import type { Metadata, Viewport } from 'next'
import './director-global.css'
import styles from './director.module.css'

export const metadata: Metadata = {
  title: 'Director Dashboard — POS ERP',
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  themeColor: '#060B1A',
}

export default function DirectorLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <div className={styles.shell}>{children}</div>
}
