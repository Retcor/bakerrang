// Safari asks for audio in ranges and will not play without them.
export const sendAudio = (req, res, { audio }) => {
  res.setHeader('Content-Type', 'audio/mpeg')
  res.setHeader('Accept-Ranges', 'bytes')
  const ranges = req.headers.range ? req.range(audio.length) : undefined
  if (ranges === -1) {
    res.setHeader('Content-Range', `bytes */${audio.length}`)
    res.statusCode = 416
    return res.end()
  }
  let body = audio
  if (ranges?.type === 'bytes' && ranges.length === 1) {
    const [{ start, end }] = ranges
    body = audio.subarray(start, end + 1)
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${audio.length}`)
  }
  res.setHeader('Content-Length', body.length)
  res.end(body)
}
