import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

/**
 * Audio-session setup + diagnostics.
 *
 * `playsInSilentMode: true` is the iOS silent-switch fix: expo-audio
 * maps it to the AVAudioSession `.playback` category, so previews and
 * full audio play even with the ringer switch off (like Spotify).
 * It is re-asserted before every track load and test tone, because an
 * interruption/route change can deactivate the session — asserting it
 * once at mount and swallowing failures was a silent-failure risk.
 */
export const TUNELY_AUDIO_MODE = {
  playsInSilentMode: true,
  shouldPlayInBackground: true,
  interruptionMode: 'doNotMix',
  allowsRecording: false,
  shouldRouteThroughEarpiece: false,
} as const;

export const AUDIO_MODE_INFO =
  'playsInSilentMode on (ignores silent switch) · background playback on · '
  + 'interruption: doNotMix';

export async function ensureAudioMode(): Promise<void> {
  await setAudioModeAsync({ ...TUNELY_AUDIO_MODE });
}

/** 0.7s 440Hz sine tone as a WAV data URI (no bundled asset needed). */
function toneDataUri(): string {
  const sampleRate = 44100;
  const frames = Math.floor(sampleRate * 0.7);
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  writeAscii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, frames * 2, true);
  for (let frame = 0; frame < frames; frame += 1) {
    const envelope = Math.min(1, frame / 2000)
      * Math.min(1, (frames - frame) / 4000);
    const value = Math.sin((2 * Math.PI * 440 * frame) / sampleRate);
    view.setInt16(44 + frame * 2, Math.round(value * envelope * 0.6 * 32767), true);
  }
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

/**
 * Profile → Test sound: plays a generated tone through the same audio
 * mode as music, proving output works independent of any stream URL.
 * Throws with a readable message when the session/player fails.
 */
export async function playTestTone(volume: number): Promise<void> {
  await ensureAudioMode();
  const player = createAudioPlayer({ uri: toneDataUri() });
  player.volume = Math.max(volume, 0.8);
  player.play();
  // Release the one-shot player after the tone finishes.
  setTimeout(() => {
    try {
      player.remove();
    } catch {
      // Already released; nothing to clean up.
    }
  }, 1500);
}
