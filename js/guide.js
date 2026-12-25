/* Where's the money? The free guide on /free/. Look, words and motion come from the approved sample. Tests: node --test tests/*.cjs */
(function(){'use strict';
const P=[
{n:'Seen',h:'Views only count if a buyer is watching.',i:'f103',q:"Open your Instagram insights and find your viewers' top cities. Is the area you serve there? No list yet? Tap Can't check.",a:["My area isn't on the list","It's there, but not first","My area is first"],f:'Write down three questions customers asked you this month. Answer one in each of your next three posts, and say your city and your service in the first line.'},
{n:'Understood',h:'If they have to guess, they leave.',i:'f91',q:"Show your profile to someone who doesn't know your business. Give them five seconds, then ask what you sell and where.",a:['They got neither','They got one of the two','They got both'],f:"Rewrite your bio in this order: what you do, who it's for, where, and how to start.",s:"Private dinners and wedding catering in Toronto. Send your date and we'll send a menu.",l:'Example'},
{n:'Captured',h:"A follower isn't a contact.",i:'f104',q:'If your account disappeared tonight, how many of the people who have asked about your work could you still reach?',a:['None of them','Some, scattered through my phone','All of them, from one list'],f:'Make one page with one form: name, email, and what they need. Put it in your bio, mention it in your next three posts, and keep every answer in one list.'},
{n:'Asked',h:"You can't get a yes to a question you never asked.",i:'f109',q:'Find the offers in your last nine posts. Count reels too.',a:['There are no offers',"There's an offer, but no next step","There's an offer with a clear next step"],f:"Write one offer post with four lines: what it is, who it's for, where the price starts, and what to do next."},
{n:'Followed up',h:'Go back to the people who already asked.',i:'f115',q:'Find the last five people you gave a price to, at least a week ago. How many heard from you again within a week?',a:['None of them','Some of them','All of them'],f:'Send this today to someone you gave a price to.',s:'Hi [name], you asked about [service] last week. I have [date] and [date] open. Want one of them?',l:'Copy this'}];
// 0, 1, 2 are scores. 3 means the reader couldn't check it, so it never counts as a leak.
function weakest(a){const lo=Math.min(...a);return{lo,k:a.indexOf(lo),none:lo===3,clean:lo>=2,tie:a.filter(x=>x===lo).length>1,left:a.includes(3)}}
if(typeof module!=='undefined'&&module.exports){module.exports={P,weakest};return}

P.forEach(p=>{for(const k in p)p[k]=Array.isArray(p[k])?p[k].map(s=>s.replace(/'/g,'\u2019')):p[k].replace(/'/g,'\u2019')});
const $=i=>document.getElementById(i),KEY='gnd-guide-1',CIRC='<svg viewBox="0 0 320 220" aria-hidden="true"><path pathLength="1" d="M92 26c70-22 176-16 208 18 30 36 26 100-24 130-62 32-184 28-226-10-32-36-18-104 42-140"/></svg>';
let S={open:false,a:[],prev:null},at=0,busy=false;
try{const o=JSON.parse(localStorage.getItem(KEY));const ok=a=>Array.isArray(a)&&a.length<=5&&[...a].every(v=>v===0||v===1||v===2||v===3);if(o&&ok(o.a))S={open:!!o.open,a:o.a,prev:ok(o.prev)&&o.prev.length===5?o.prev:null,on:Number(o.on)||0}}catch(e){}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}};
const day=n=>{const d=S.on?new Date(S.on):new Date();d.setDate(d.getDate()+n);return d.toLocaleDateString('en-CA',{weekday:'long',month:'long',day:'numeric'})};
const say=p=>p.s?`<div class="say"><p>${p.s}</p><button class="txt" data-copy="${p.s}">Copy it</button></div>`:'';
function start(){
$('reel').innerHTML=P.map(p=>`<div class="mark"><img src="/assets/guide/${p.i}.jpg" alt=""><svg viewBox="0 0 320 220" aria-hidden="true"><path pathLength="1" d="M214 62C224 74 232 86 240 102 254 66 274 36 304 12"/></svg></div>`).join('');
$('ans').innerHTML=[0,1,2].map(i=>`<button type="button" data-v="${i}"></button>`).join('')}
const days=low=>$('days').innerHTML=[['Today',low?'Score your page. Your lowest number is circled above.':'Score your page and find your lowest number.'],['Tomorrow','Start that one fix. Leave the other four alone.'],['The next two weeks','Finish the fix, and answer everyone who responds the same day.'],[day(14),'Score that point again, and count how many people asked about your work. If it went up, move to your next lowest.']].map(d=>`<li><b>${d[0]}</b><p>${d[1]}</p></li>`).join('');
function ask(){const p=P[at];$('reel').style.setProperty('--i',at);[...$('reel').children].forEach((e,i)=>e.className='mark'+(i===at?' now':i<at?' done':'')+(S.a[i]<3?' hit':''));
 $('qn').textContent=p.n;$('qt').textContent=p.q;[...$('ans').children].forEach((b,i)=>{b.textContent=p.a[i];b.setAttribute('aria-pressed',S.a[at]===i)});
 $('count').textContent=`${at+1} of 5`;$('prev').style.visibility=at?'visible':'hidden'}
function reach(low){days(low);['fix','plan','next'].forEach(i=>$(i).hidden=false);nav()}
function others(skip){$('mh').textContent=skip<0?'All five fixes':'The other four, for later';$('rest').innerHTML=P.map((p,i)=>i===skip?'':`<details><summary>${p.n}</summary><p>${p.h}</p><p>${p.f}</p>${say(p)}</details>`).join('')}
function result(move){const{lo,k,none,clean,tie,left}=weakest(S.a),p=P[k],mark=v=>v===3?'Not checked':`Scored ${v}`;
 $('ask').hidden=true;$('res').hidden=false;$('leak').textContent=none?'Nothing scored yet.':clean?'No leak today.':`Your leak: ${p.n}.`;
 $('why').textContent=none?'Score it again when you can check at least one point. All five fixes are below.':clean?(left?'You scored 2 on everything you checked. Come back for the rest.':'You scored 2 on all five. Score again in two weeks.'):`You scored ${lo}. ${tie?'More than one point tied, so start with the earliest. ':''}Fix this one first and leave the other four alone.${left?' We left out anything you couldn\u2019t check.':''}`;
 $('sheet').className='sheet';$('sheet').innerHTML=P.map((q,i)=>{const w=S.prev&&S.a[i]!==3&&S.prev[i]!==S.a[i]?`, was ${S.prev[i]===3?'not checked':S.prev[i]}`:'';return`<li class="${i===k&&!clean?'low':''}"><div class="mark"><img src="/assets/guide/${q.i}.jpg" alt="">${i===k&&!clean?CIRC:''}</div><div><b>${q.n}</b><span>${mark(S.a[i])}${w}</span></div></li>`}).join('');
 $('tofix').hidden=clean;$('mine').innerHTML=clean?'':`<img class="pic" src="/assets/guide/${p.i}.jpg" alt=""><div><h2>${p.h}</h2><p class="do">${p.f}</p>${say(p)}</div>`;$('mine').hidden=clean;others(clean?-1:k);reach(!clean);
 const low=$('sheet').querySelector('.low .mark');if(low){const see=new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting)){$('sheet').classList.add('drawn');see.disconnect()}},{threshold:.6,rootMargin:'0px 0px -70px'});see.observe(low)}
 if(move){$('score').scrollIntoView();$('leak').focus({preventScroll:true})}}
function pick(v){if(busy)return;busy=true;S.a[at]=v;save();$('reel').children[at].classList.toggle('hit',v<3);[...$('ans').children].forEach((x,i)=>x.setAttribute('aria-pressed',i===v));
 setTimeout(()=>{busy=false;if(at<4){at++;ask()}else{S.on=Date.now();save();result(true)}},220)}
function wire(){secs.forEach(i=>io.observe($(i)));
$('ans').onclick=e=>{const b=e.target.closest('button');if(b)pick(+b.dataset.v)};$('cant').onclick=()=>pick(3);
$('prev').onclick=()=>{if(at&&!busy){at--;ask()}};
$('again').onclick=()=>{S.prev=S.a;S.a=[];save();at=0;$('res').hidden=true;$('ask').hidden=false;['fix','plan','next'].forEach(i=>$(i).hidden=true);ask();nav();$('score').scrollIntoView()};
}
function enter(name,first){$('gate').hidden=true;$('in').hidden=false;$('guide').hidden=false;$('nav').hidden=false;
 const full=S.a.length===5;$('hi').textContent=first?(name?`You\u2019re in, ${name}.`:'You\u2019re in.'):'Welcome back.';
 $('back').textContent=full?`Your scores are saved on this device.`:"Grab your phone and your last nine posts. It takes about ten minutes.";$('go').textContent=full?'See your score':S.a.length?'Pick up where you left off':'Start the five questions';
 if(full)result(false);else{at=S.a.length;ask()}nav();if(first)$('hi').focus({preventScroll:true})}

// The guide is its own file, fetched once the reader is in.
let loading=null;
const load=()=>loading=loading||fetch('/free/guide.html').then(r=>{if(!r.ok)throw r.status;return r.text()}).then(t=>{
 const d=new DOMParser().parseFromString(t,'text/html');document.body.append(d.getElementById('guide'),d.getElementById('nav'));start();wire()}).catch(e=>{loading=null;throw e});
const open=(name,first)=>{S.open=true;save();load().then(()=>enter(name,first),()=>{$('gate').hidden=true;$('in').hidden=false;$('hi').textContent='The guide didn\u2019t load.';$('back').textContent='Check your connection and refresh this page. You won\u2019t need to sign up again.';$('go').hidden=true})};

// Sign-up done (js/signup.js). A second call only brings the news that a slow sign-up went through.
let pdf=null,isIn=false,wrong=null,mail='';
$('gate').addEventListener('gnd:signup',e=>{const{saved,email,firstName,pdfUrl}=e.detail;pdf=pdfUrl||pdf;if(email===wrong)return;mail=email;$('sent').textContent=saved?`We\u2019re emailing your own link to ${email}, so you can open this on any device.`:`Our sign-up is slow right now. Keep this page open and we\u2019ll email your own link to ${email} once it goes through.`;if(isIn){$('gate').hidden=true;$('in').hidden=false;return}isIn=true;open(firstName,true)});
// Typed the wrong address: bring the form back. Late news about the old one is ignored until they send again.
$('redo').onclick=()=>{wrong=mail;$('in').hidden=true;$('gate').hidden=false;$('free-email').select()};$('gate').addEventListener('submit',()=>wrong=null,true);

// The emailed link, /free/?t=code. It proves the address once the reader taps or types. A mail scanner that only loads the page proves nothing.
// Kept for this visit, so a refresh doesn't lose it.
let code=new URLSearchParams(location.search).get('t'),asked=null;try{code?sessionStorage.setItem('gnd-code',code):code=sessionStorage.getItem('gnd-code')}catch(e){}
const confirmLink=()=>asked=asked||fetch('https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/guide/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:code})})
 .then(r=>r.ok?r.json():{},()=>({})).then(d=>{pdf=d.pdfUrl||pdf;if(!pdf)asked=null});
if(code){$('redo').hidden=true;history.replaceState(null,'',location.pathname);['pointerdown','keydown'].forEach(t=>addEventListener(t,e=>{if(e.isTrusted)confirmLink()}))}

document.onclick=e=>{const c=e.target.closest('[data-copy]');if(c)navigator.clipboard?.writeText(c.dataset.copy).then(()=>c.textContent='Copied',()=>c.textContent='Press and hold the text to copy');
 const d=e.target.closest('[data-pdf]');if(d)Promise.resolve(code&&!pdf?confirmLink():0).then(()=>{if(pdf)location.href=pdf;else d.textContent=code?'The PDF didn\u2019t load. Tap to try again':'Open the link in your email to get the PDF'})};
const secs=['score','fix','plan','next'];let cur=0;
function nav(){[...$('nav').children].forEach((a,i)=>{const off=$(secs[i]).hidden;a.classList.toggle('off',off);off?a.setAttribute('tabindex','-1'):a.removeAttribute('tabindex');a.classList.toggle('on',!off&&i<=cur);i===cur?a.setAttribute('aria-current','true'):a.removeAttribute('aria-current')})}
const io=new IntersectionObserver(es=>{es.forEach(e=>{if(e.isIntersecting){cur=secs.indexOf(e.target.id);nav()}})},{rootMargin:'-45% 0px -50% 0px'});
// Each strip holds two identical sets, so moving by half its width loops cleanly.
document.querySelectorAll('.roll .film').forEach(f=>{f.innerHTML+=f.innerHTML});
let held=false;const run=on=>$('rolls').classList.toggle('still',held||!on);
$('hold').onclick=()=>{held=!held;run(true);$('hold').textContent=held?'Play film':'Pause film'};
new IntersectionObserver(es=>run(es[es.length-1].isIntersecting)).observe($('rolls'));
if(S.open||code)open('',false);
})();
