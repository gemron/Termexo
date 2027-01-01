'use strict';
const byId=id=>document.getElementById(id),modal=byId('viewer'),full=byId('full');
const all=[...document.querySelectorAll('[data-slide]')].sort((a,b)=>Number(a.dataset.slide)-Number(b.dataset.slide));
const movies=Array.from(document.querySelectorAll('video'));
function pauseRest(active){movies.forEach(v=>{if(v!==active&&!v.paused)v.pause()})}
movies.forEach(v=>v.addEventListener('play',()=>pauseRest(v)));
let current=0,x=0,y=0;
function view(n){
 current=(n+all.length)%all.length;
 const a=all[current];full.src=a.href;full.alt=a.querySelector('img').alt;
 byId('counter').textContent=(current+1)+' / '+all.length;
 if(!modal.open){pauseRest();modal.showModal()}
}
if(modal.showModal)all.forEach((a,i)=>a.addEventListener('click',e=>{
 if(e.ctrlKey||e.shiftKey||e.altKey||e.metaKey)return;
 e.preventDefault();view(i)
}));
byId('next').onclick=()=>view(current+1);
byId('prev').onclick=()=>view(current-1);
byId('close').onclick=()=>modal.close();
modal.addEventListener('click',e=>{if(e.target===modal)modal.close()});
modal.addEventListener('keydown',e=>{if(e.altKey||e.metaKey||e.ctrlKey)return;if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();view(current+(e.key==='ArrowLeft'?-1:1))}});
full.addEventListener('touchstart',e=>{x=e.touches.length===1?e.touches[0].clientX:null;y=e.touches[0].clientY},{passive:true});
full.addEventListener('touchend',e=>{if(x==null||!e.changedTouches.length)return;const dx=e.changedTouches[0].clientX-x,dy=e.changedTouches[0].clientY-y;if(Math.abs(dx)>52&&Math.abs(dy)<Math.abs(dx)*.55)view(current+(dx<0?1:-1))},{passive:true});