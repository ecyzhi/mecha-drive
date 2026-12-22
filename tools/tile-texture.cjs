// Makes an image tileable: blends it with a copy shifted by half, weighted away from the seams,
// and writes a JPEG. Usage: node tools/tile-texture.cjs <in.png> <out.jpg> <size>
const fs=require('fs');const {chromium}=require('playwright');const [,,src,out,size]=process.argv;
(async()=>{const b=await chromium.launch();const p=await b.newPage();
const r=await p.evaluate(async({data,S})=>{const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
const c=document.createElement('canvas');c.width=c.height=S;const g=c.getContext('2d');g.drawImage(img,0,0,S,S);const A=g.getImageData(0,0,S,S);
const h=S/2;
// One axis at a time: blend with a copy shifted by half along that axis only, so the copy's own
// seam (in the middle) always falls where the original is used in full.
const pass=(src,ax)=>{const O=new ImageData(S,S);for(let y=0;y<S;y++)for(let x=0;x<S;x++){const sx=ax?x:(x+h)%S,sy=ax?(y+h)%S:y;const e=(ax?Math.min(y,S-1-y):Math.min(x,S-1-x))/h;const w=Math.min(1,e*3.0);const i=(y*S+x)*4,j=(sy*S+sx)*4;for(let k=0;k<3;k++)O.data[i+k]=src.data[i+k]*w+src.data[j+k]*(1-w);O.data[i+3]=255;}return O;};
g.putImageData(pass(pass(A,0),1),0,0);return c.toDataURL('image/jpeg',0.82).split(',')[1];},{data:fs.readFileSync(src).toString('base64'),S:+size});
fs.writeFileSync(out,Buffer.from(r,'base64'));await b.close();console.log(out,fs.statSync(out).size)})();
