import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import QRCode from 'qrcode';

export type Card = { releaseNo: number; applicantId: string; centreId: string; shift: number };

export async function renderCard(card: Card, verifyUrl: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const line = (text: string, y: number, size = 12) => page.drawText(text, { x: 30, y, size, font });
  line('ParikshaHub admit card (demo)', 260, 16);
  line(`Applicant: ${card.applicantId}`, 225);
  line(`Centre: ${card.centreId}`, 205);
  line(`Shift: ${card.shift}`, 185);
  line(`Release: ${card.releaseNo}`, 165);
  // TODO: embed the candidate's real photo; there is no applicant service yet.
  page.drawRectangle({ x: 300, y: 160, width: 80, height: 100, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  page.drawText('PHOTO', { x: 320, y: 205, size: 11, font });
  const qr = await doc.embedPng(await QRCode.toBuffer(verifyUrl, { margin: 1, width: 240 }));
  page.drawImage(qr, { x: 30, y: 20, width: 120, height: 120 });
  return Buffer.from(await doc.save());
}
