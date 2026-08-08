export interface Transport {
  connect?(): Promise<void>
  close?(): void | Promise<void>
  send?(data: string): Promise<void>
  onClose?(handler: (closeCode?: number) => void): void
}
