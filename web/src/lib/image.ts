/**
 * Achica una foto antes de subirla. Las de un teléfono pesan 3-8 MB y el
 * servidor acepta ~370 KB: aquí se reducen de tamaño, no de paciencia.
 */
export async function shrinkImage(file: File, { max, keepAlpha = false }: { max: number; keepAlpha?: boolean }): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) throw new Error("imagen vacía");
    let size = max;
    let quality = 0.82;
    for (let i = 0; i < 6; i++) {
      const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("sin lienzo");
      if (!keepAlpha) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = keepAlpha ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", quality);
      if (data.length < 400_000) return data;
      size = Math.round(size * 0.8);
      quality -= 0.08;
    }
    throw new Error("imagen demasiado grande");
  } finally {
    URL.revokeObjectURL(url);
  }
}
