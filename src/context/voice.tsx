// Placeholder file - Voice Mode has been removed
// This file exists to prevent compilation errors in files that conditionally import it

export type VoiceContextState = {
  voiceState: 'idle' | 'recording' | 'processing'
  voiceAudioLevels: number[]
  voiceError: string | null
  voiceWarmingUp: boolean
  voiceInterimTranscript: string
}

const initialVoiceState: VoiceContextState = {
  voiceState: 'idle',
  voiceAudioLevels: [],
  voiceError: null,
  voiceWarmingUp: false,
  voiceInterimTranscript: '',
}

export const useVoiceState = <T,>(selector: (state: VoiceContextState) => T): T =>
  selector(initialVoiceState)

export const useSetVoiceState = () =>
  (_updater: VoiceContextState | ((prev: VoiceContextState) => VoiceContextState)) => {}

export const useGetVoiceState = () => () => initialVoiceState
