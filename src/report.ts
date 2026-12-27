import { promises as fs } from "node:fs";
import path from "node:path";
import { formatBytes } from "./format.js";
import { isWithin, type DirNode, type Scan } from "./scanner.js";
import { dataDir } from "./store.js";

const MAX_DEPTH = 8;

type Cell = [name: string, size: number, files: number, children: Cell[]];

/** Keep folders that are big enough to see. The rest shows up as part of the parent. */
function visible(node: DirNode, min: number, depth = 0): Cell {
  const children = depth < MAX_DEPTH ? node.children.filter((c) => c.size >= min).sort((a, b) => b.size - a.size).slice(0, 60) : [];
  return [node.name, node.size, node.files, children.map((c) => visible(c, min, depth + 1))];
}

export async function writeReport(scan: Scan, abs: string, node: DirNode): Promise<string> {
  const files = scan.topFiles.filter((f) => isWithin(abs, f.path)).slice(0, 50).map((f) => [path.relative(abs, f.path), f.size, new Date(f.mtimeMs).toISOString().slice(0, 10)]);
  const [, size, count, children] = visible(node, node.size / 2000);
  // "<" is escaped so that no file name can close the script tag.
  const data = JSON.stringify({ root: [abs, size, count, children], files, sep: path.sep, date: new Date(scan.finishedAt ?? Date.now()).toISOString().slice(0, 10) }).replace(/</g, "\\u003c");
  const now = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const file = dataDir("reports", `${path.basename(abs).replace(/[^\w.-]+/g, "-") || abs.replace(/\W+/g, "") || "root"}-${now}.html`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, PAGE.replace("__TITLE__", () => `Disk report, ${formatBytes(node.size)}`).replace("__DATA__", () => data));
  return file;
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>__TITLE__</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#fbfbfa,#121315);--fg:light-dark(#1b1c1e,#ececea);--mute:light-dark(#5b6068,#9aa0a8);--line:light-dark(#e4e4e0,#2c2e33)}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1200px;padding:24px 20px 48px;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,"Segoe UI",sans-serif}
h1{font-size:1.5rem;margin:0}h2{font-size:1.1rem;margin:32px 0 8px}
.mute{color:var(--mute)}
#crumbs{margin:16px 0 8px;display:flex;flex-wrap:wrap;gap:4px}
button{font:inherit;color:inherit;border:0;background:none;padding:2px 6px;border-radius:5px;cursor:pointer}
#crumbs button:hover{background:var(--line)}
#map{position:relative;height:min(65vh,620px);border:1px solid var(--line);border-radius:8px;overflow:hidden}
#map button,#map div{position:absolute;overflow:hidden;text-align:left;border:1px solid var(--bg);border-radius:4px;padding:5px 7px;font-size:12.5px;line-height:1.3;display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;color:#14181d;white-space:nowrap;text-overflow:ellipsis}
#map div{background:light-dark(#dfe3e8,#8b929b)}
#map button:disabled{cursor:default}
#map button:not(:disabled):hover,#map button:focus-visible{outline:3px solid var(--fg);outline-offset:-3px}
table{width:100%;border-collapse:collapse;font-size:14px}
td{padding:6px 12px 6px 0;border-top:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}
td:not(:last-child){width:1%;padding-right:24px;white-space:nowrap;font-variant-numeric:tabular-nums}
</style></head><body>
<h1 id="title"></h1><div class="mute" id="sub"></div>
<nav id="crumbs" aria-label="Current folder"></nav><div id="map"></div>
<h2>Largest files</h2><table id="files"></table>
<script>
const D=__DATA__,$=i=>document.getElementById(i),colors=["#9cc7ee","#a9d8b0","#f5cf8e","#cdb8ea","#f0b3ae","#9fd8d6","#dfd28c","#e8b6d3"];
const size=b=>{let u=0;while(b>=1024&&u<5){b/=1024;u++}return b.toFixed(u&&b<100?1:0)+" "+["B","KB","MB","GB","TB","PB"][u]};
const add=(p,tag,text)=>{const e=document.createElement(tag);e.textContent=text;p.append(e);return e};
$("title").textContent=size(D.root[1])+" in "+D.root[0];
$("sub").textContent=D.root[2].toLocaleString()+" files, scanned "+D.date+". Click a folder to look inside.";
let trail=[D.root];
// Squarified treemap: fill rows along the short side while the boxes keep getting squarer.
function layout(items,x,y,w,h){
  const out=[];let left=items.reduce((s,i)=>s+i.size,0),i=0;
  while(i<items.length&&left>0&&w>0&&h>0){
    const scale=w*h/left,side=Math.min(w,h);let row=[],sum=0,worst=Infinity;
    while(i+row.length<items.length){
      const s=sum+items[i+row.length].size,all=[...row,items[i+row.length]],t=s*scale/side;
      const bad=Math.max(...all.map(r=>{const l=r.size*scale/t;return Math.max(l/t,t/l)}));
      if(bad>worst)break;row=all;sum=s;worst=bad;
    }
    const t=sum*scale/side;let at=0;
    for(const r of row){const l=r.size*scale/t;out.push(w<h?{...r,x:x+at,y,w:l,h:t}:{...r,x,y:y+at,w:t,h:l});at+=l}
    if(w<h){y+=t;h-=t}else{x+=t;w-=t}
    left-=sum;i+=row.length;
  }
  return out;
}
function draw(){
  const now=trail[trail.length-1],map=$("map"),box=map.getBoundingClientRect();
  $("crumbs").replaceChildren();map.replaceChildren();
  trail.forEach((n,i)=>{add($("crumbs"),"button",n[0]+(i<trail.length-1?" ›":"")).onclick=()=>{trail=trail.slice(0,i+1);draw()}});
  const items=now[3].map((n,i)=>({n,size:n[1],color:colors[i%colors.length]})),rest=now[1]-items.reduce((s,i)=>s+i.size,0);
  if(rest>0)items.push({size:rest});
  items.sort((a,b)=>b.size-a.size);
  for(const c of layout(items,0,0,box.width-2,box.height-2)){
    const label=c.n?c.n[0]:"Files and small folders",e=add(map,c.n?"button":"div","");
    e.style.cssText="left:"+c.x+"px;top:"+c.y+"px;width:"+c.w+"px;height:"+c.h+"px"+(c.color?";background:"+c.color:"");
    e.title=label+"\\n"+size(c.size);
    if(c.w>44&&c.h>24)add(e,"b",label);
    if(c.w>44&&c.h>42)add(e,"span",size(c.size))
    if(c.n){e.setAttribute("aria-label",label+", "+size(c.size));e.disabled=!c.n[3].length;e.onclick=()=>{trail.push(c.n);draw()}}
  }
}
for(const f of D.files){const r=add($("files"),"tr","");add(r,"td",size(f[1]));add(r,"td",f[2]);add(r,"td",f[0])}
addEventListener("resize",draw);draw();
</script></body></html>`;
