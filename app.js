const $=id=>document.getElementById(id);
let S={};try{S=JSON.parse(localStorage.getItem('sardli')||'{}')||{}}catch(e){S={}}
const en=T.en;
const tr=k=>(T[S.lang]&&T[S.lang][k])||en[k]||'';
const guessLang=()=>{const l=(navigator.language||'ar').slice(0,2);return LANGS[l]&&!LANGS[l].hidden?l:'ar'};
const guessCountry=()=>{const r=((navigator.language||'').split('-')[1]||'').toUpperCase();return COUNTRIES.find(c=>c[0]===r)?r:'EG'};
if(typeof S!=='object'||S===null)S={};if(!LANGS[S.lang]||LANGS[S.lang].hidden)S.lang=guessLang();S.country=S.country||guessCountry();
S.tz=S.tz||Intl.DateTimeFormat().resolvedOptions().timeZone||'Africa/Cairo';
const save=()=>localStorage.setItem('sardli',JSON.stringify(S));
function fillOpts(sel,items,val){sel.innerHTML='';items.forEach(([v,t])=>{const o=document.createElement('option');o.value=v;o.textContent=t;sel.appendChild(o)});sel.value=val}
function render(){
 const L=LANGS[S.lang];document.documentElement.lang=S.lang;document.documentElement.dir=L.dir;
 document.querySelectorAll('[data-i]').forEach(e=>e.textContent=tr(e.dataset.i));
 document.title=tr('title');
 const bs=$('biz').selectedIndex,ss=$('svc').selectedIndex;
 fillOpts($('biz'),[1,2,3,4,5,6,7,8].map(i=>[i,tr('b'+i)]),Math.max(bs,0)+1);
 fillOpts($('svc'),[1,2,3,4,5,6].map(i=>[i,tr('o'+i)]),Math.max(ss,0)+1);
 fillOpts($('sl'),Object.entries(LANGS).filter(([c,l])=>!l.hidden||c===S.lang).map(([c,l])=>[c,l.n]),S.lang);
 let dn;try{dn=new Intl.DisplayNames([S.lang],{type:'region'})}catch(_){}
 fillOpts($('sc'),COUNTRIES.map(c=>[c[0],dn?dn.of(c[0]):c[0]]).sort((a,b)=>a[1].localeCompare(b[1],S.lang)),S.country);
 let tzs=[];try{tzs=Intl.supportedValuesOf('timeZone')}catch(_){tzs=[S.tz]}
 if(!tzs.includes(S.tz))tzs.push(S.tz);
 fillOpts($('st2'),tzs.map(z=>[z,z.replace(/_/g,' ')]),S.tz);
 const c=COUNTRIES.find(x=>x[0]===S.country);$('cur').textContent=c?c[1]:'USD';
 clock();
}
function clock(){try{$('clk').textContent=tr('set_time')+': '+new Intl.DateTimeFormat(S.lang,{timeZone:S.tz,hour:'2-digit',minute:'2-digit',weekday:'short'}).format(new Date())}catch(_){}}
setInterval(clock,30000);
$('sl').onchange=e=>{S.lang=e.target.value;save();render()};
$('sc').onchange=e=>{S.country=e.target.value;const c=COUNTRIES.find(x=>x[0]===S.country);if(c)S.tz=c[2];save();render()};
$('st2').onchange=e=>{S.tz=e.target.value;save();render()};
render();
if('serviceWorker' in navigator)addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));
let dp;const ib=$('inst');
addEventListener('beforeinstallprompt',e=>{e.preventDefault();dp=e;ib.style.display='inline-block'});
ib.onclick=async()=>{if(dp){dp.prompt();dp=null;ib.style.display='none'}};
$('f').onsubmit=async e=>{e.preventDefault();const f=e.target,d=new FormData(f);
 const t=`${tr('msg_hi')} ${d.get('name')}.\n${tr('msg_biz')}: ${f.biz.selectedOptions[0].textContent}\n${tr('msg_svc')}: ${f.svc.selectedOptions[0].textContent}\n${tr('msg_ct')}: ${d.get('contact')}\n[${S.country} / ${S.tz} / ${S.lang}]\n${d.get('msg')||''}`.trim();
 let ok=true;try{await navigator.clipboard.writeText(t)}catch(_){ok=false}
 let box=$('cp');if(box)box.remove();
 if(ok){$('st').textContent=tr('f_done')}else{$('st').textContent=tr('f_fail');box=document.createElement('textarea');box.id='cp';box.readOnly=true;box.rows=6;box.value=t;box.style.cssText='width:100%;margin-top:8px';$('st').after(box);box.select()}
 window.open('https://ig.me/m/sar_dli','_blank')};
