export const config = {
  api: {
    bodyParser: false
  }
};

const MAX_BYTES = 5 * 1024 * 1024;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const contentType = String(req.headers["content-type"] || "");
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!contentType.toLowerCase().startsWith("multipart/form-data") || !boundaryMatch) {
    return res.status(415).json({
      error: "Expected multipart/form-data. In iOS Shortcuts, use Form with a File field named image."
    });
  }

  try {
    const chunks = [];
    let total = 0;

    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_BYTES) {
        return res.status(413).json({ error: "Image is too large. Maximum size is 5 MB." });
      }
      chunks.push(chunk);
    }

    const body = Buffer.concat(chunks);
    const boundary = Buffer.from("--" + (boundaryMatch[1] || boundaryMatch[2]).trim());
    const parts = [];
    let cursor = 0;

    while (cursor < body.length) {
      const start = body.indexOf(boundary, cursor);
      if (start === -1) break;
      const headerStart = start + boundary.length;
      if (body.subarray(headerStart, headerStart + 2).toString() === "--") break;

      const dataStart = body.indexOf(Buffer.from("\r\n\r\n"), headerStart);
      if (dataStart === -1) break;
      const next = body.indexOf(boundary, dataStart + 4);
      if (next === -1) break;

      const headers = body.subarray(headerStart, dataStart).toString("utf8");
      const dataEnd = Math.max(dataStart + 4, next - 2);
      const data = body.subarray(dataStart + 4, dataEnd);
      parts.push({ headers, data });
      cursor = next;
    }

    const imagePart = parts.find((part) =>
      /name="image"/i.test(part.headers) && /filename="/i.test(part.headers)
    );

    if (!imagePart || imagePart.data.length === 0) {
      return res.status(400).json({
        error: 'No image file found. Check that the Form field is named "image" and its value is the Photos variable.'
      });
    }

    const mimeMatch = imagePart.headers.match(/content-type:\s*([^\r\n]+)/i);
    const mimeType = (mimeMatch?.[1] || "application/octet-stream").trim();

    if (!mimeType.startsWith("image/")) {
      return res.status(415).json({ error: "The uploaded file is not an image." });
    }

    return res.status(200).json({
      received: true,
      filename: (imagePart.headers.match(/filename="([^"]*)"/i) || [])[1] || "screenshot",
      mimeType,
      sizeBytes: imagePart.data.length,
      message: "Screenshot received successfully. This endpoint currently verifies upload only; it does not identify a live opponent or retrieve a live deck."
    });
  } catch (error) {
    return res.status(500).json({ error: "Could not receive the screenshot." });
  }
}
