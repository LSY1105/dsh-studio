// 会话日志是多帧 zstd 追加写：每写一批就追加一个独立帧。
// Node 的 zstdDecompressSync 只解**第一帧**（实测 v24.19：多帧拼接只回第一帧的内容），
// 而目标机上那条路走的是 zstd 命令行 —— 开发机的 PATH 里没有 zstd，整个上下文面板就空了。
// 所以这里自己按帧结构算长度：magic 扫描不可靠（压缩数据里也可能出现 magic 字节），
// 帧头 + 块头都是自描述的，按位解析能确定每一帧的边界。
//
// 纯函数，不依赖 node:zlib（解压那一步由调用方注入，便于在缺 zstd 的 Node 上退回命令行）。

/** zstd 帧 magic：规范写 0xFD2FB528，磁盘上是小端 28 B5 2F FD，readUInt32LE 读出来就是 0xFD2FB528。 */
export const ZSTD_MAGIC = 0xfd2fb528
/** 可跳过帧 magic 的高位（0x184D2A50..0x184D2A5F）。 */
const SKIPPABLE_MASK = 0xfffffff0
const SKIPPABLE_BASE = 0x184d2a50

/**
 * 从 start 开始量一帧的长度；数据不完整 / 保留块类型 / 不是帧头时返回 -1。
 * 帧结构（RFC 8878）：
 *   magic(4) + frame_header_descriptor(1) [+ window_descriptor] [+ dictionary_id]
 *   [+ frame_content_size] + blocks[3 字节头 + 载荷] [+ content_checksum(4)]
 */
export function frameLengthAt(buf, start) {
  if (!Buffer.isBuffer(buf) || start < 0 || start + 4 > buf.length) return -1
  const magic = buf.readUInt32LE(start)
  if ((magic & SKIPPABLE_MASK) === SKIPPABLE_BASE) {
    if (start + 8 > buf.length) return -1
    const size = buf.readUInt32LE(start + 4)
    const total = 8 + size
    return start + total <= buf.length ? total : -1
  }
  if (magic !== ZSTD_MAGIC) return -1
  let at = start + 4
  if (at >= buf.length) return -1
  const descriptor = buf[at]
  at += 1
  const contentSizeFlag = (descriptor >> 6) & 3
  const singleSegment = (descriptor >> 5) & 1
  const checksum = (descriptor >> 2) & 1
  const dictionaryFlag = descriptor & 3
  if (singleSegment === 0) at += 1 // window descriptor
  at += [0, 1, 2, 4][dictionaryFlag]
  if (contentSizeFlag === 0) at += singleSegment === 1 ? 1 : 0
  else at += [0, 2, 4, 8][contentSizeFlag]
  for (;;) {
    if (at + 3 > buf.length) return -1
    const header = buf[at] | (buf[at + 1] << 8) | (buf[at + 2] << 16)
    at += 3
    const last = header & 1
    const type = (header >> 1) & 3
    const size = header >>> 3
    if (type === 1) at += 1
    else if (type === 0 || type === 2) at += size
    else return -1 // 3 = 保留块类型
    if (at > buf.length) return -1
    if (last === 1) break
  }
  if (checksum === 1) at += 4
  if (at > buf.length) return -1
  return at - start
}

/** 整个文件里每一帧的 [start, end)。尾部半帧（正在写）不返回，前面读到的照常给。 */
export function frameRanges(buf) {
  const out = []
  if (!Buffer.isBuffer(buf) || buf.length === 0) return out
  let at = 0
  while (at < buf.length) {
    const length = frameLengthAt(buf, at)
    if (length <= 0) break
    out.push({ start: at, end: at + length })
    at += length
  }
  return out
}

/**
 * 解出整份日志。decompress 由调用方注入（默认 node:zlib 的 zstdDecompressSync）；
 * 单帧坏掉只丢那一帧，不整体抛 —— 日志正在被追加写时最后半帧本来就解不开。
 */
export function decodeZstdLog(buf, decompress) {
  const ranges = frameRanges(buf)
  if (ranges.length === 0) return ''
  let text = ''
  for (const range of ranges) {
    try {
      const out = decompress(buf.subarray(range.start, range.end))
      text += Buffer.isBuffer(out) ? out.toString('utf8') : String(out ?? '')
    } catch {
      // 坏帧跳过：其余帧里的会话事件仍然可用
    }
  }
  return text
}
