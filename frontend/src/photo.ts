// The profile photo. The page's security policy allows no data: images, so it is drawn on a canvas.
const SIDE = 256;

/** Cuts a square from the middle and draws it again, which also drops what a phone hides in a photo, such as the place. */
export async function pack(file: File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Choose a JPG, PNG or WebP picture.");
  if (file.size > 10_000_000) throw new Error("This picture is over 10 MB. Choose a smaller one.");
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("The browser can't open this picture. Try another one.");
  });
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const side = Math.min(picture.width, picture.height);
  canvas.getContext("2d")!.drawImage(
    picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, SIDE, SIDE,
  );
  picture.close();
  return canvas.toDataURL("image/webp", 0.85);
}

export async function draw(photo: string, canvas: HTMLCanvasElement) {
  const bytes = Uint8Array.from(atob(photo.split(",")[1]), (c) => c.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes]));
  canvas.width = canvas.height = SIDE;
  canvas.getContext("2d")!.drawImage(picture, 0, 0, SIDE, SIDE);
  picture.close();
}
