import { connectorIcon } from './build-access' with { type: 'macro' };

export const iconPath = '/pmx-canvas.png';
const icon = connectorIcon();
export const iconBytes = Buffer.from(icon, 'base64');
export function connectorInfo(origin: string) {
  return {
    name: 'pmx-canvas',
    version: '1',
    title: 'PMX Canvas',
    websiteUrl: origin,
    icons: [`data:image/png;base64,${icon}`, origin + iconPath].map((src) => ({
      src,
      mimeType: 'image/png',
      sizes: ['96x96'],
    })),
  };
}
