// A small incremental parser for Server-Sent Events (the observer's `GET /api/observer`): text chunks in, whole
// frames out. Comment lines (": keepalive") are skipped; `event:` names the frame (default "message"); the
// `data:` lines are joined with newlines. Line ends may be LF, CRLF or CR, and a chunk may end anywhere, even
// between the CR and the LF of one line end. Pure, so it is tested in Node.

export interface SseFrame {
  event: string;
  data: string;
}

export function createSseParser(): (chunk: string) => SseFrame[] {
  let buffer = ''; // normalised to LF
  let pendingCr = false; // the last chunk ended in a CR: its LF may be the next chunk's first character
  return (chunk) => {
    let text = chunk;
    if (pendingCr) {
      if (text.startsWith('\n')) text = text.slice(1);
      pendingCr = false;
    }
    if (text.endsWith('\r')) {
      pendingCr = true;
      text = `${text.slice(0, -1)}\n`;
    }
    buffer += text.replace(/\r\n?/g, '\n');
    const frames: SseFrame[] = [];
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
      if (data.length) frames.push({ event, data: data.join('\n') });
    }
    return frames;
  };
}
