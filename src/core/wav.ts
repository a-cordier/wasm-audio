/*
 * Copyright (C) 2020 Antoine CORDIER
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *         http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * PCM16 WAV encoding — the byte-format twin of the sample store (the store
 * keeps ENCODED bytes, so a capture must become a file before it becomes a
 * sample). Browser port of scripts/factory-samples.mjs `toWav`, generalized
 * to 1–2 interleaved channels.
 */
export function toWav(channels: Float32Array[], sampleRate: number): ArrayBuffer {
  const numChannels = Math.min(2, channels.length);
  const frames = channels[0]?.length ?? 0;
  const blockAlign = numChannels * 2;
  const dataLen = frames * blockAlign;
  const wav = new DataView(new ArrayBuffer(44 + dataLen));

  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) wav.setUint8(offset + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  wav.setUint32(4, 36 + dataLen, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, numChannels, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * blockAlign, true);
  wav.setUint16(32, blockAlign, true);
  wav.setUint16(34, 16, true);
  ascii(36, "data");
  wav.setUint32(40, dataLen, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      wav.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(s * 32767))), true);
      offset += 2;
    }
  }
  return wav.buffer;
}
