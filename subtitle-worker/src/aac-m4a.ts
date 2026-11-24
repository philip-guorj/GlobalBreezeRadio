/** ADTS(AAC) 裸流 → 合法 M4A（ftyp + moov + mdat）。
 *
 *  背景：live 模式的裸流交给 Whisper（CF AI / Groq）时，裸 ADTS 不被接受
 *  （Groq 直接 `unsupported_audio_format`）；之前只封 ftyp+mdat、没有 moov，
 *  Groq 报 `invalid_media_file`——MP4 解析器需要 moov 里的 stsd/mp4a/esds
 *  才知道怎么解码这些 sample。
 *
 *  这里按 MP4 规范拼一个最小但合法的单轨 AAC 文件：
 *  ftyp / moov(mvhd, trak(tkhd, mdia(mdhd, hdlr, minf(smhd, dinf, stbl(stsd(mp4a+esds),
 *  stts, stsc, stsz, stco))))) / mdat。AudioSpecificConfig 从第一帧 ADTS 头推出来，
 *  一帧 = 1024 个采样。
 *
 *  返回 null 表示没解析出可用帧，调用方自行回退。
 */

const SR_TABLE = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function u32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function u16(n: number): Uint8Array {
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
}

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function box(kind: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([u32(body.length + 8), ascii(kind), body]);
}

function fullBox(kind: string, version: number, flags: number, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([u32(body.length + 12), ascii(kind), new Uint8Array([version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]), body]);
}

const MATRIX = concat([
  u32(0x10000), u32(0), u32(0),
  u32(0), u32(0x10000), u32(0),
  u32(0), u32(0), u32(0x40000000),
]);

export function wrapAdtsAsM4a(raw: Uint8Array): Uint8Array | null {
  const frames: Uint8Array[] = [];
  let asc0 = -1;
  let asc1 = -1;
  let rate = 44100;
  let channels = 2;
  let off = 0;
  while (off + 7 <= raw.length) {
    // ADTS 同步字：0xFFF，且 layer 位必须为 0（&0x08 == 0）
    // ADTS 同步字：0xFFF + layer 两位必须为 00（MP3 头如 0xFFFB 的 layer=01，不能当 ADTS）
    if (raw[off] !== 0xff || (raw[off + 1] & 0xf6) !== 0xf0) {
      off += 1;
      continue;
    }
    const protectionAbsent = raw[off + 1] & 0x01;
    const hdrLen = protectionAbsent ? 7 : 9;
    // 帧长是 13 bit 字段（含头），比「找下一个同步字」可靠：payload 里可能正好有 0xFFF
    const frameLen = ((raw[off + 3] & 0x03) << 11) | (raw[off + 4] << 3) | ((raw[off + 5] & 0xe0) >> 5);
    if (frameLen < hdrLen || off + frameLen > raw.length) {
      off += 1; // 假同步字：长度不成立，继续往后找
      continue;
    }
    // 帧尾必须紧跟下一个同步字（或正好到流尾），否则同样是假同步字
    if (off + frameLen < raw.length - 1) {
      if (raw[off + frameLen] !== 0xff || (raw[off + frameLen + 1] & 0xf0) !== 0xf0) {
        off += 1;
        continue;
      }
    }
    if (asc0 < 0) {
      const objectType = ((raw[off + 2] >> 6) & 0x03) + 1; // profile+1
      const freqIdx = (raw[off + 2] >> 2) & 0x0f;
      const chanCfg = ((raw[off + 2] & 0x01) << 2) | ((raw[off + 3] >> 6) & 0x03);
      rate = freqIdx < SR_TABLE.length ? SR_TABLE[freqIdx] : 44100;
      channels = chanCfg === 7 ? 8 : chanCfg || 2;
      asc0 = (objectType << 3) | (freqIdx >> 1);
      asc1 = ((freqIdx & 1) << 7) | (chanCfg << 3);
    }
    frames.push(raw.subarray(off + hdrLen, off + frameLen));
    off += frameLen;
  }
  // 至少 4 个连续帧才认（防止在非 ADTS 数据里凑巧凑出假帧）
  if (frames.length < 4) return null;

  const count = frames.length;
  const mediaDuration = count * 1024;
  const rateHi = rate << 16;

  // esds：ES_Descriptor(0x03) / DecoderConfigDescriptor(0x04) / DecoderSpecificInfo(0x05) / SLConfig(0x06)
  const dsiBody = concat([new Uint8Array([0x05, 2, asc0, asc1])]);
  const dcdBody = concat([
    new Uint8Array([0x40, 0x15]), // objectTypeIndication=AAC, streamType=audio
    new Uint8Array([0x00, 0x00, 0x00]), // bufferSizeDB
    u32(128000), // maxBitrate
    u32(128000), // avgBitrate
    dsiBody,
  ]);
  const dcd = concat([new Uint8Array([0x04, dcdBody.length]), dcdBody]);
  const sl = new Uint8Array([0x06, 1, 0x02]);
  const esBody = concat([new Uint8Array([0x00, 0x01, 0x00]), dcd, sl]);
  const es = concat([new Uint8Array([0x03, esBody.length]), esBody]);
  const esds = fullBox("esds", 0, 0, es);

  const mp4aPayload = concat([
    new Uint8Array(6), // reserved
    u16(1), // data_reference_index
    new Uint8Array(8), // version/revision/vendor
    u16(channels),
    u16(16), // samplesize
    new Uint8Array(4), // pre_defined + reserved
    u32(rateHi),
    esds,
  ]);
  const stsd = fullBox("stsd", 0, 0, u32(1), box("mp4a", mp4aPayload));
  const stts = fullBox("stts", 0, 0, u32(1), u32(count), u32(1024));
  const stsc = fullBox("stsc", 0, 0, u32(1), u32(1), u32(count), u32(1));
  const sizes = concat(frames.map((f) => u32(f.length)));
  const stsz = fullBox("stsz", 0, 0, u32(0), u32(count), sizes);

  const buildMoov = (chunkOffset: number): Uint8Array => {
    const stco = fullBox("stco", 0, 0, u32(1), u32(chunkOffset));
    const stbl = box("stbl", stsd, stts, stsc, stsz, stco);
    const smhd = fullBox("smhd", 0, 0, u16(0), u16(0));
    const urlBox = fullBox("url ", 0, 1);
    const dref = fullBox("dref", 0, 0, u32(1), urlBox);
    const dinf = box("dinf", dref);
    const minf = box("minf", smhd, dinf, stbl);
    const mdhd = fullBox("mdhd", 0, 0, u32(0), u32(0), u32(rate), u32(mediaDuration), u16(0x55c4), u16(0));
    const hdlr = fullBox("hdlr", 0, 0, u32(0), ascii("soun"), new Uint8Array(12), ascii("SoundHandler\u0000"));
    const mdia = box("mdia", mdhd, hdlr, minf);
    const tkhd = fullBox(
      "tkhd",
      0,
      3,
      u32(0),
      u32(0),
      u32(1), // track_ID
      u32(0),
      u32(mediaDuration),
      new Uint8Array(8),
      u16(0), // layer
      u16(0), // alternate_group
      u16(0x0100), // volume
      u16(0), // reserved
      MATRIX,
      u32(0), // width
      u32(0), // height
    );
    const trak = box("trak", tkhd, mdia);
    const mvhd = fullBox(
      "mvhd",
      0,
      0,
      u32(0),
      u32(0),
      u32(1000), // timescale
      u32(mediaDuration), // duration (ms, 按 1024/rate 换算的近似值足够)
      u32(0x00010000), // rate
      u16(0x0100), // volume
      new Uint8Array(10),
      MATRIX,
      new Uint8Array(24),
      u32(2), // next_track_ID
    );
    return box("moov", mvhd, trak);
  };

  const ftyp = box("ftyp", ascii("M4A "), u32(0), ascii("M4A "), ascii("isom"));
  const moovDraft = buildMoov(0);
  const chunkOffset = ftyp.length + moovDraft.length + 8; // mdat 头 8 字节
  const moov = buildMoov(chunkOffset);
  const mdat = box("mdat", concat(frames));
  return concat([ftyp, moov, mdat]);
}
