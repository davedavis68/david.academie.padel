// David Padel Académie : serveur sans dépendance (Node 22.13+)
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
try{process.loadEnvFile(path.join(__dirname,'.env'))}catch{}
const E=process.env, PORT=E.PORT||3000, BASE=(E.BASE_URL||`http://localhost:${PORT}`).replace(/\/$/,'');
const PRICES={1:5000,2:5400,3:5800,4:6000}; // centimes, total pour 1 h
const COURTS=4; // terrains pour les cours (le 5e terrain, 1v1, n'est pas utilisé pour les cours)
// Les fichiers du site sont dans le dossier public ; à défaut, à côté de server.js
const PUB=fs.existsSync(path.join(__dirname,'public'))?path.join(__dirname,'public'):__dirname;
const db=new DatabaseSync(E.DB_FILE||path.join(__dirname,'padel.db'));
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT,email TEXT UNIQUE,phone TEXT,pass TEXT,admin INTEGER DEFAULT 0,coach INTEGER DEFAULT 0,consent INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id),expires INTEGER);
CREATE TABLE IF NOT EXISTS slots(coach_id INTEGER REFERENCES users(id),start TEXT,PRIMARY KEY(coach_id,start));
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users(id),coach_id INTEGER REFERENCES users(id),start TEXT,players INTEGER,price INTEGER,method TEXT,status TEXT,paid INTEGER DEFAULT 0,stripe TEXT,created INTEGER,reminded INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS teams(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users(id),captain TEXT,category TEXT,players TEXT,created INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS one_per_slot ON bookings(coach_id,start) WHERE status IN('pending','confirmed');`);
try{db.exec('ALTER TABLE users ADD COLUMN consent INTEGER')}catch{}
const q=(s,...a)=>db.prepare(s).all(...a), one=(s,...a)=>db.prepare(s).get(...a), run=(s,...a)=>db.prepare(s).run(...a);

// Les créneaux sont des heures locales belges "AAAA-MM-JJ HH:MM"
const local=(ms=Date.now())=>new Date(ms).toLocaleString('sv-SE',{timeZone:'Europe/Brussels'}).slice(0,16);
const hash=(p,salt=crypto.randomBytes(16).toString('hex'))=>salt+':'+crypto.scryptSync(p,salt,32).toString('hex');
const check=(p,h)=>crypto.timingSafeEqual(Buffer.from(hash(p,h.split(':')[0])),Buffer.from(h));
if(E.ADMIN_EMAIL&&E.ADMIN_PASSWORD){
 run(`INSERT INTO users(name,email,phone,pass,admin,coach) VALUES('David',?,?,?,1,1) ON CONFLICT(email) DO UPDATE SET pass=excluded.pass,admin=1,coach=1`,E.ADMIN_EMAIL.toLowerCase(),E.ADMIN_PHONE||'',hash(E.ADMIN_PASSWORD));
}

// Notifications (Brevo). Sans clé API, les messages sont seulement affichés dans la console.
async function brevo(url,body){
 const r=await fetch('https://api.brevo.com/v3/'+url,{method:'POST',headers:{'api-key':E.BREVO_API_KEY,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('Brevo '+r.status+' '+await r.text());
}
async function notify(user,subject,text){
 if(!E.BREVO_API_KEY){console.log(`[message simulé] ${user.email} | ${subject} | ${text}`);return true}
 let ok=false;
 try{await brevo('smtp/email',{sender:{name:'David Padel Académie',email:E.MAIL_FROM},to:[{email:user.email}],subject,textContent:text});ok=true}catch(e){console.error(e.message)}
 const tel=(user.phone||'').replace(/[^\d+]/g,'').replace(/^00/,'+').replace(/^0/,'+32');
 if(E.SMS_ENABLED==='1'&&tel)try{await brevo('transactionalSMS/send',{sender:'DavidPadel',recipient:tel,content:text,type:'transactional'});ok=true}catch(e){console.error(e.message)}
 return ok;
}
const when=s=>new Date(s.replace(' ','T')+'Z').toLocaleDateString('fr-BE',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'})+' à '+s.slice(11);
function confirmed(id){
 const b=one('SELECT b.*,u.name,u.email,u.phone,c.name AS coach FROM bookings b JOIN users u ON u.id=user_id JOIN users c ON c.id=coach_id WHERE b.id=?',id);
 const info=`${when(b.start)} avec ${b.coach}, ${b.players} joueur(s), ${b.price/100} € (${b.paid?'payé en ligne':'à payer sur place'})`;
 notify(b,'Cours de padel confirmé',`Votre cours est confirmé : ${info}.`);
 for(const a of q('SELECT * FROM users WHERE admin=1 OR id=?',b.coach_id))notify(a,'Nouvelle réservation',`${b.name} (${b.phone}) : ${info}.`);
}

// Paiement en ligne (Stripe Checkout : Bancontact et carte)
async function stripe(url,params){
 const r=await fetch('https://api.stripe.com/v1/'+url,{method:params?'POST':'GET',headers:{authorization:'Bearer '+E.STRIPE_SECRET_KEY},body:params&&new URLSearchParams(params),signal:AbortSignal.timeout(15000)});
 const j=await r.json();if(!r.ok)throw Error(j.error?.message||'Erreur Stripe');return j;
}
async function sync(b){ // aligne une réservation en attente sur l'état Stripe
 if(!b.stripe){if(Date.now()-b.created>120000)run("UPDATE bookings SET status='cancelled' WHERE id=? AND status='pending'",b.id);return}
 const s=await stripe('checkout/sessions/'+b.stripe);
 if(s.payment_status==='paid'){if(run("UPDATE bookings SET status='confirmed',paid=1 WHERE id=? AND status='pending'",b.id).changes)confirmed(b.id)}
 else if(s.status==='expired')run("UPDATE bookings SET status='cancelled' WHERE id=? AND status='pending'",b.id);
}
let busy=false;
async function tick(){
 if(busy)return;busy=true;
 try{
  for(const b of q("SELECT * FROM bookings WHERE status='pending'"))await sync(b).catch(e=>console.error(e.message));
  // rappel dans les 24 h qui précèdent le cours
  for(const b of q("SELECT b.*,u.email,u.phone FROM bookings b JOIN users u ON u.id=user_id WHERE status='confirmed' AND reminded=0 AND start>? AND start<=?",local(),local(Date.now()+864e5)))
   if(await notify(b,'Rappel : votre cours de padel',`Rappel : cours de padel ${when(b.start)}. À bientôt !`))run('UPDATE bookings SET reminded=1 WHERE id=?',b.id);
  run('DELETE FROM sessions WHERE expires<?',Date.now());
 }finally{busy=false}
}

// Un cours dure 1 h et peut commencer à chaque quart d'heure
const mins=s=>Date.parse(s.replace(' ','T')+'Z')/60000;
const active=()=>q("SELECT coach_id,players,start FROM bookings WHERE status IN('pending','confirmed')").map(b=>({c:b.coach_id,n:b.players,t:mins(b.start)}));
const coachBusy=(list,c,t)=>list.some(b=>b.c===c&&Math.abs(b.t-t)<60);
const courtsFull=(list,t)=>[t,...list.map(b=>b.t).filter(x=>x>t&&x<t+60)].some(p=>list.filter(b=>b.t<=p&&p<b.t+60).length>=COURTS);
function free(c,n){const list=active();return q('SELECT start FROM slots WHERE coach_id=? AND start>? ORDER BY start',c,local()).map(s=>s.start).filter(s=>!coachBusy(list,c,mins(s))&&!courtsFull(list,mins(s)))}
const fail=(code,msg)=>{throw Object.assign(Error(msg),{code})};
const tries=new Map();
function teamInput(d){return{captain:String(d.captain||'').trim().slice(0,80),category:String(d.category||'').trim().slice(0,60),players:(Array.isArray(d.players)?d.players:[]).slice(0,8).map(p=>String(p||'').trim().slice(0,80)).filter(Boolean)}}
function login(res,id){
 const t=crypto.randomBytes(32).toString('hex');
 run('INSERT INTO sessions VALUES(?,?,?)',t,id,Date.now()+30*864e5);
 res.setHeader('set-cookie',`sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${BASE.startsWith('https')?'; Secure':''}`);
}
async function api(req,res,url){
 const token=/(?:^|; )sid=(\w+)/.exec(req.headers.cookie||'')?.[1];
 const me=token&&one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE token=? AND expires>?',token,Date.now());
 let d={};
 if(req.method==='POST'){
  if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'Format invalide');
  let raw='';for await(const c of req){raw+=c;if(raw.length>1e5)fail(413,'Requête trop grande')}
  try{d=JSON.parse(raw||'{}')||{}}catch{fail(400,'Requête invalide')}
 }
 const route=req.method+' '+url.pathname.slice(5);
 const need=()=>me||fail(401,'Connectez-vous pour continuer');
 const staff=()=>need().coach||me.admin||fail(403,'Réservé aux coachs');
 const boss=()=>need().admin||fail(403,'Réservé au responsable');
 const target=id=>{staff();const c=me.admin?+id||me.id:me.id;return one('SELECT 1 FROM users WHERE id=? AND coach=1',c)?c:fail(400,'Coach introuvable')};
 if(route==='GET me')return{user:me?{id:me.id,name:me.name,email:me.email,admin:!!me.admin,coach:!!me.coach}:null,prices:PRICES,online:!!E.STRIPE_SECRET_KEY,now:local()};
 if(route==='POST register'||route==='POST login'){
  const ip=req.socket.remoteAddress+'|'+String(d.email).toLowerCase(),t=tries.get(ip)||{n:0,at:Date.now()};
  if(Date.now()-t.at>9e5){t.n=0;t.at=Date.now()}
  if(++t.n>10)fail(429,'Trop d’essais, réessayez dans 15 minutes');tries.set(ip,t);
  const email=String(d.email||'').trim().toLowerCase(),pw=String(d.password||'');
  if(route==='POST login'){
   const u=one('SELECT * FROM users WHERE email=?',email);
   if(!u||!u.pass.includes(':')||!check(pw,u.pass))fail(400,'E-mail ou mot de passe incorrect');
   login(res,u.id);return{}
  }
  const name=String(d.name||'').trim().slice(0,80),phone=String(d.phone||'').trim().slice(0,20);
  if(!name||!/^\S+@\S+\.\S+$/.test(email)||!/^\+?[\d ./-]{8,}$/.test(phone)||pw.length<8)fail(400,'Vérifiez le nom, l’e-mail, le téléphone et le mot de passe (8 caractères minimum)');
  if(d.consent!==true)fail(400,'Veuillez accepter la politique de confidentialité');
  if(one('SELECT 1 FROM users WHERE email=?',email))fail(400,'Un compte existe déjà avec cet e-mail');
  login(res,run('INSERT INTO users(name,email,phone,pass,consent) VALUES(?,?,?,?,?)',name,email,phone,hash(pw),Date.now()).lastInsertRowid);return{}
 }
 if(route==='POST logout'){run('DELETE FROM sessions WHERE token=?',token||'');return{}}
 if(route==='GET coaches')return q('SELECT id,name FROM users WHERE coach=1 ORDER BY admin DESC,name');
 if(route==='GET slots')return free(+url.searchParams.get('coach')||0,+url.searchParams.get('players')||1);
  if(route==='POST book'){
  need();const {start,players,method}=d,coachId=+d.coach||0;
  if(!PRICES[players]||!['site','online'].includes(method))fail(400,'Choix invalide');
  if(method==='online'&&!E.STRIPE_SECRET_KEY)fail(400,'Le paiement en ligne n’est pas encore activé');
  if(!one('SELECT 1 FROM slots s JOIN users u ON u.id=s.coach_id WHERE u.coach=1 AND coach_id=? AND start=? AND start>?',coachId,String(start),local()))fail(400,'Ce créneau n’est plus disponible');
  const list=active(),t=mins(start);
  if(coachBusy(list,coachId,t))fail(409,'Ce coach a déjà un cours à cette heure');
  if(courtsFull(list,t))fail(409,'Les 4 terrains de cours sont déjà réservés à cette heure');
  let id;
  try{id=run('INSERT INTO bookings(user_id,coach_id,start,players,price,method,status,created) VALUES(?,?,?,?,?,?,?,?)',me.id,coachId,start,+players,PRICES[players],method,method==='site'?'confirmed':'pending',Date.now()).lastInsertRowid}
  catch{fail(409,'Ce créneau vient d’être réservé')}
  if(method==='site'){confirmed(id);return{}}
  try{
   const s=await stripe('checkout/sessions',{mode:'payment','payment_method_types[0]':'bancontact','payment_method_types[1]':'card','line_items[0][quantity]':1,'line_items[0][price_data][currency]':'eur','line_items[0][price_data][unit_amount]':PRICES[players],'line_items[0][price_data][product_data][name]':`Cours de padel ${when(start)} (${players} joueur(s))`,customer_email:me.email,expires_at:Math.floor(Date.now()/1000)+1860,success_url:BASE+'/?paiement=retour#cours',cancel_url:BASE+'/#cours'});
   run('UPDATE bookings SET stripe=? WHERE id=?',s.id,id);return{url:s.url}
  }catch(e){run("UPDATE bookings SET status='cancelled' WHERE id=?",id);console.error(e.message);fail(502,'Paiement indisponible, réessayez ou payez sur place')}
 }
 if(route==='GET bookings'){
  need();for(const b of q("SELECT * FROM bookings WHERE user_id=? AND status='pending'",me.id))await sync(b).catch(e=>console.error(e.message));
  return q("SELECT b.id,start,players,price,paid,status,c.name AS coachName FROM bookings b JOIN users c ON c.id=coach_id WHERE user_id=? AND status!='cancelled' ORDER BY start DESC",me.id)
 }
 if(route==='POST cancel'){
  need();const b=one("SELECT * FROM bookings WHERE id=? AND status='confirmed'",+d.id||0);
  if(!b||(b.user_id!==me.id&&b.coach_id!==me.id&&!me.admin))fail(404,'Réservation introuvable');
  if(b.start<=local())fail(400,'Ce cours est déjà passé');
  if(!me.admin&&b.coach_id!==me.id&&b.start<=local(Date.now()+1728e5))fail(400,'Annulation impossible à moins de 48 h : contactez le coach');
  run("UPDATE bookings SET status='cancelled' WHERE id=?",b.id);
  const text=`Le cours du ${when(b.start)} est annulé.${b.paid?' Remboursement à effectuer par le coach.':''}`;
  for(const u of q('SELECT * FROM users WHERE id IN(?,?) OR admin=1',b.user_id,b.coach_id))notify(u,'Cours annulé',text);
  return{}
 }
 if(route==='GET admin'){const c=target(url.searchParams.get('coach'));return{coach:c,teams:me.admin?q('SELECT t.id,t.captain,t.category,t.players,u.email,u.phone FROM teams t LEFT JOIN users u ON u.id=t.user_id ORDER BY t.id DESC').map(t=>({...t,players:JSON.parse(t.players)})):[],coaches:me.admin?q('SELECT id,name,email,admin FROM users WHERE coach=1 ORDER BY admin DESC,name'):[],slots:free(c,1),history:q("SELECT b.id,start,players,price,paid,b.status,u.name,u.phone,u.email,c.name AS coachName FROM bookings b JOIN users u ON u.id=user_id JOIN users c ON c.id=coach_id WHERE (b.status='cancelled' OR start<=?) AND (? OR coach_id=?) ORDER BY start DESC LIMIT 100",local(),me.admin,me.id),bookings:q("SELECT b.id,start,players,price,paid,b.status,u.name,u.phone,u.email,c.name AS coachName FROM bookings b JOIN users u ON u.id=user_id JOIN users c ON c.id=coach_id WHERE b.status!='cancelled' AND start>? AND (? OR coach_id=?) ORDER BY start",local(),me.admin,me.id)}}
 if(route==='POST slots'){
  const c=target(d.coach),{date,from,to,weeks}=d;
  const m=v=>/^([01]\d|2[0-3]):(00|15|30|45)$/.test(v)?+v.slice(0,2)*60+ +v.slice(3):NaN;
  if(!/^\d{4}-\d\d-\d\d$/.test(date)||isNaN(Date.parse(date))||!(m(from)<=m(to))||!(weeks>=1&&weeks<=26))fail(400,'Choisissez une date et des heures au quart d’heure (ex. 11:45)');
  for(let w=0;w<weeks;w++){const day=new Date(Date.parse(date)+w*7*864e5).toISOString().slice(0,10);
   for(let t=m(from);t<=m(to);t+=60){const s=`${day} ${String(t/60|0).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;if(s>local())run('INSERT OR IGNORE INTO slots VALUES(?,?)',c,s)}}
  return{}
 }
 if(route==='POST unslot'){const c=target(d.coach);if(one("SELECT 1 FROM bookings WHERE coach_id=? AND start=? AND status IN('pending','confirmed')",c,String(d.start)))fail(400,'Créneau réservé : annulez d’abord la réservation');run('DELETE FROM slots WHERE coach_id=? AND start=?',c,String(d.start));return{}}
 if(route==='POST paid'){staff();run("UPDATE bookings SET paid=1 WHERE id=? AND method='site' AND (? OR coach_id=?)",+d.id||0,me.admin,me.id);return{}}
 if(route==='POST delete'){ // suppression définitive, sans message ; l'horaire est refermé
  staff();const b=one('SELECT * FROM bookings WHERE id=? AND (? OR coach_id=?)',+d.id||0,me.admin,me.id);
  if(!b)fail(404,'Cours introuvable');
  if(b.status==='pending')fail(400,'Paiement en cours : réessayez plus tard');
  run('DELETE FROM bookings WHERE id=?',b.id);
  if(b.status==='confirmed')run('DELETE FROM slots WHERE coach_id=? AND start=?',b.coach_id,b.start);
  return{}
 }
 if(route==='POST deleteaccount'){ // le client supprime son compte ; seuls les cours payés restent, sans ses coordonnées
  need();
  if(me.admin||me.coach)fail(400,'Un coach ne peut pas supprimer son compte ici : contactez le responsable');
  if(!me.pass.includes(':')||!check(String(d.password||''),me.pass))fail(400,'Mot de passe incorrect');
  if(one("SELECT 1 FROM bookings WHERE user_id=? AND status IN('pending','confirmed') AND start>?",me.id,local()))fail(400,'Annulez d’abord vos cours à venir');
  run('DELETE FROM bookings WHERE user_id=? AND paid=0',me.id);run('DELETE FROM teams WHERE user_id=?',me.id);
  run('DELETE FROM sessions WHERE user_id=?',me.id);
  run("UPDATE users SET name='Compte supprimé',email='supprime-'||id||'@invalid',phone='',pass='!',consent=NULL WHERE id=?",me.id);
  res.setHeader('set-cookie','sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');return{}
 }
 if(route==='POST team'){ // inscription d'une équipe interclubs
  need();const captain=String(d.captain||'').trim().slice(0,80),category=String(d.category||'').trim().slice(0,60);
  const players=(Array.isArray(d.players)?d.players:[]).slice(0,8).map(p=>String(p||'').trim().slice(0,80)).filter(Boolean);
  if(!captain||!category||!players.length)fail(400,'Indiquez le capitaine, la catégorie et au moins un joueur');
  if(one('SELECT COUNT(*) AS n FROM teams WHERE user_id=?',me.id).n>=10)fail(400,'Trop d’équipes inscrites avec ce compte');
  run('INSERT INTO teams(user_id,captain,category,players,created) VALUES(?,?,?,?,?)',me.id,captain,category,JSON.stringify(players),Date.now());
  for(const a of q('SELECT * FROM users WHERE admin=1'))notify(a,'Nouvelle équipe interclubs',`${captain} (${category}) : ${players.join(', ')}. Contact : ${me.name}, ${me.phone}.`);
  return{}
 }
 if(route==='POST adminteam'){ // équipe ajoutée à la main par le responsable
  boss();const category=String(d.category||'').trim().slice(0,60),captain=String(d.captain||'').trim().slice(0,80);
  const players=(Array.isArray(d.players)?d.players:[]).slice(0,8).map(p=>String(p||'').trim().slice(0,80)).filter(Boolean);
  if(!category)fail(400,'Indiquez la catégorie (ex. Monsieur Md300)');
  run('INSERT INTO teams(user_id,captain,category,players,created) VALUES(NULL,?,?,?,?)',captain,category,JSON.stringify(players),Date.now());return{}
 }
 if(route==='GET myteams'){need();return q('SELECT id,captain,category,players FROM teams WHERE user_id=? ORDER BY id DESC',me.id).map(t=>({...t,players:JSON.parse(t.players)}))}
 if(route==='POST updateteam'){ // modifiable par le capitaine qui l'a inscrite et par le responsable
  need();const t=one('SELECT * FROM teams WHERE id=?',+d.id||0);
  if(!t||(t.user_id!==me.id&&!me.admin))fail(404,'Équipe introuvable');
  const {captain,category,players}=teamInput(d);
  if(!category||(t.user_id&&(!captain||!players.length)))fail(400,'Indiquez le capitaine, la catégorie et au moins un joueur');
  run('UPDATE teams SET captain=?,category=?,players=? WHERE id=?',captain,category,JSON.stringify(players),t.id);
  if(!me.admin)for(const a of q('SELECT * FROM users WHERE admin=1'))notify(a,'Équipe interclubs modifiée',`${captain} (${category}) : ${players.join(', ')}. Contact : ${me.name}, ${me.phone}.`);
  return{}
 }
 if(route==='POST deleteownteam'){
  need();const t=one('SELECT * FROM teams WHERE id=? AND user_id=?',+d.id||0,me.id);if(!t)fail(404,'Équipe introuvable');
  run('DELETE FROM teams WHERE id=?',t.id);
  for(const a of q('SELECT * FROM users WHERE admin=1'))notify(a,'Équipe interclubs supprimée',`L’équipe ${t.captain} (${t.category}) a été supprimée par ${me.name}, ${me.phone}.`);
  return{}
 }
 if(route==='POST deleteteam'){boss();run('DELETE FROM teams WHERE id=?',+d.id||0);return{}}
 if(route==='POST addcoach'){
  boss();const name=String(d.name||'').trim().slice(0,80),email=String(d.email||'').trim().toLowerCase(),phone=String(d.phone||'').trim().slice(0,20),pw=String(d.password||'');
  if(!name||!/^\S+@\S+\.\S+$/.test(email)||!/^\+?[\d ./-]{8,}$/.test(phone)||pw.length<8)fail(400,'Vérifiez le nom, l’e-mail, le GSM et le mot de passe (8 caractères minimum)');
  if(one('SELECT 1 FROM users WHERE email=?',email))fail(400,'Cet e-mail a déjà un compte : utilisez une autre adresse');
  run('INSERT INTO users(name,email,phone,pass,coach) VALUES(?,?,?,?,1)',name,email,phone,hash(pw));return{}
 }
 if(route==='POST removecoach'){
  boss();const c=+d.id||0;
  if(one('SELECT 1 FROM users WHERE id=? AND admin=1',c))fail(400,'Le responsable ne peut pas être retiré');
  if(one("SELECT 1 FROM bookings WHERE coach_id=? AND status IN('pending','confirmed') AND start>?",c,local()))fail(400,'Ce coach a des cours à venir : annulez-les d’abord');
  run('DELETE FROM slots WHERE coach_id=?',c);run('UPDATE users SET coach=0 WHERE id=?',c);return{}
 }
 fail(404,'Introuvable')
}
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.webmanifest':'application/manifest+json'};
http.createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://x');
  if(url.pathname.startsWith('/api/')){const out=await api(req,res,url);res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});return res.end(JSON.stringify(out))}
  const name=url.pathname==='/'?'index.html':path.basename(url.pathname),file=path.join(PUB,name);
  if(!types[path.extname(name)]||name==='server.js'||!fs.existsSync(file)){res.writeHead(404);return res.end()}
  res.writeHead(200,{'content-type':types[path.extname(name)]});res.end(fs.readFileSync(file));
 }catch(e){if(!e.code||typeof e.code!=='number')console.error(e);const c=typeof e.code==='number'?e.code:500;res.writeHead(c,{'content-type':'application/json'});res.end(JSON.stringify({error:c===500?'Erreur serveur':e.message}))}
}).listen(PORT,()=>{console.log('Site prêt : '+BASE);tick();setInterval(tick,60000)});
