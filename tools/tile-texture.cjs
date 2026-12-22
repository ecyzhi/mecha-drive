// Makes an image tileable: blends it with a copy shifted by half, weighted away from the seams,
// and writes a JPEG. Usage: node tools/tile-texture.cjs <in.png> <out.jpg> <size>
const fs=require('fs');const {chromium}=require('playwright');const [,,src,out,size]=process.argv;
(async()=>{const b=await chromium.launch();const p=await b.newPage();
const r=await p.evaluate(async({data,S})=>{const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
const c=document.createElement('canvas');c.width=c.height=S;const g=c.getContext('2d');g.drawImage(img,0,0,S,S);const A=g.getImageData(0,0,S,S);
const h=S/2;const B=new ImageData(S,S);for(let y=0;y<S;y++)for(let x=0;x<S;x++){const sx=(x+h)%S,sy=(y+h)%S;const i=(y*S+x)*4,j=(sy*S+sx)*4;for(let k=0;k<4;k++)B.data[i+k]=A.data[j+k];}
const O=new ImageData(S,S);for(let y=0;y<S;y++)for(let x=0;x<S;x++){const ex=Math.min(x,S-1-x)/h,ey=Math.min(y,S-1-y)/h;const w=Math.min(1,Math.min(ex,ey)*3.0);const i=(y*S+x)*4;for(let k=0;k<3;k++)O.data[i+k]=A.data[i+k]*w+B.data[i+k]*(1-w);O.data[i+3]=255;}
g.putImageData(O,0,0);return c.toDataURL('image/jpeg',0.82).split(',')[1];},{data:fs.readFileSync(src).toString('base64'),S:+size});
fs.writeFileSync(out,Buffer.from(r,'base64'));await b.close();console.log(out,fs.statSync(out).size)})();
