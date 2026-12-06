import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

export type Card = { releaseNo: number; applicantId: string; centreId: string; shift: number; version: number };

/** `photo` is a PNG or JPEG; without one the card shows an empty photo box. */
export const isPng = (b: Buffer) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
export const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export async function renderCard(card: Card, verifyUrl: string, photo?: Buffer) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const line = (text: string, y: number, size = 12) => page.drawText(text, { x: 30, y, size, font });
  line('ParikshaHub admit card (demo)', 260, 16);
  line(`Applicant: ${card.applicantId}`, 225);
  line(`Centre: ${card.centreId}`, 205);
  line(`Shift: ${card.shift}`, 185);
  line(`Release: ${card.releaseNo}${card.version ? `, photo ${card.version}` : ''}`, 165);
  page.drawRectangle({ x: 300, y: 160, width: 80, height: 100, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  if (photo) {
    const image = isPng(photo) ? await doc.embedPng(photo) : await doc.embedJpg(photo);
    page.drawImage(image, { x: 301, y: 161, width: 78, height: 98 });
  } else {
    page.drawText('PHOTO', { x: 320, y: 205, size: 11, font });
  }
  const qr = await doc.embedPng(await QRCode.toBuffer(verifyUrl, { margin: 1, width: 240 }));
  page.drawImage(qr, { x: 30, y: 20, width: 120, height: 120 });
  return Buffer.from(await doc.save());
}
