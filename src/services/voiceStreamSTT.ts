// Placeholder file - Voice Mode has been removed
// This file exists to prevent compilation errors in files that conditionally import it

export type FinalizeSource = unknown

export type VoiceStreamConnection = {
  close(): void
  send(data: Buffer): void
  finalize(): Promise<FinalizeSource | undefined>
}

export type ConnectVoiceStreamOptions = {
  onTranscript: (text: string, isFinal: boolean) => void
  onError: (error: string | Error, opts?: { fatal?: boolean }) => void
  onClose: () => void
  onReady: (conn: VoiceStreamConnection) => void
  [key: string]: unknown
}

export const connectVoiceStream = (
  _options: ConnectVoiceStreamOptions,
  _config?: { language: string; keyterms: string[] },
): Promise<VoiceStreamConnection | null> => {
  throw new Error('Voice mode not available')
}
export const isVoiceStreamAvailable = () => false
