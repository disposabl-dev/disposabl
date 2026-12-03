import type { Ctx2D, Frame, Answer } from './app.contract.d.ts';
export const grants = '';
export const answer: Answer = (async () => { throw new Error('No sources'); }) as Answer;
export const appId = 'dev.boat.starcatch';
export const surfaces = { sky: 1 };
export function draw(surface: string, args: any[], ctx: Ctx2D, frame: Frame) {
  if (surface !== 'sky') return false;
  const score = args[0] || 0, w = frame.width, h = frame.height;
  ctx.fillStyle = '#122a4c'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#1c4161'; ctx.fillRect(0, h * .75, w, h * .25);
  for (let i = 0; i < 22; i++) {ctx.fillStyle = '#8db9c9'; ctx.fillRect((i*83+19)%w, (i*47+17)%(h*.65), 3, 3);}
  ctx.fillStyle = '#5bb8a7'; ctx.beginPath(); ctx.arc(w*.5,h*.79,48,0,Math.PI*2); ctx.fill();
  ctx.fillStyle = '#112a45'; ctx.fillRect(w*.5-40,h*.79,80,50);
  const x = 55 + (score*57)%190, y = 65 + (score*43)%150;
  ctx.fillStyle = '#ffd66b'; ctx.beginPath();
  for (let i=0;i<10;i++){const a=-Math.PI/2+i*Math.PI/5, r=i%2?13:29; if(i===0)ctx.moveTo(x+Math.cos(a)*r,y+Math.sin(a)*r);else ctx.lineTo(x+Math.cos(a)*r,y+Math.sin(a)*r);}
  ctx.closePath(); ctx.fill();
  ctx.fillStyle='#ffffff'; ctx.fillRect(x-7,y-2,4,4); ctx.fillRect(x+3,y-2,4,4);
  return false;
}
