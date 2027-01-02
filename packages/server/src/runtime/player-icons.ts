import sharp from "sharp";
import { PLAYER_ICON_MAX_BYTES } from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { images } from "./images.js";

export async function staticWebp(
  image: string,
  maxBytes: number,
  size: number,
) {
  const bytes = Buffer.from(image, "base64");
  if (
    !bytes.length ||
    bytes.length > maxBytes ||
    bytes.toString("base64") !== image
  )
    throw new Error();
  const input = sharp(bytes, {
    limitInputPixels: 4096 * 4096,
    failOn: "warning",
  });
  const metadata = await input.metadata();
  if (
    !metadata.format ||
    !["jpeg", "png", "webp"].includes(metadata.format) ||
    !metadata.width ||
    !metadata.height ||
    Math.max(metadata.width, metadata.height) > 4096 ||
    (metadata.pages ?? 1) !== 1
  )
    throw new Error();
  // libvips can read APNG as a single PNG frame. Reject its animation control chunk too.
  if (metadata.format === "png") {
    for (let offset = 8; offset + 12 <= bytes.length;) {
      if (bytes.toString("ascii", offset + 4, offset + 8) === "acTL")
        throw new Error();
      offset += bytes.readUInt32BE(offset) + 12;
    }
  }
  return input
    .rotate()
    .resize(size, size, { fit: "inside", withoutEnlargement: true })
    .webp()
    .toBuffer();
}

/** 検証・縮小したアイコンを保存し、その名前を返す。 */
export async function playerIcon(image: string) {
  const output = await staticWebp(image, PLAYER_ICON_MAX_BYTES, 256).catch(
    () => {
      throw new AccessError(
        400,
        "ICON_INVALID",
        "JPEG・PNG・WebPの静止画を指定してください（5MiB以下、長辺4096px以下）",
      );
    },
  );
  return images().put(output);
}
