import React,{ useState, useEffect, useMemo } from 'react'
import * as XLSX from 'xlsx'
import { dbGet, dbSet, supabase } from './supabase.js'

const LT=['kids','volwassenen','coordinator','redder','onthaalmedewerker','toezichter','hulp_coordinator_np','hulp_coordinator_p']
const LL={kids:'Kids',volwassenen:'Volwassenen',coordinator:'Coördinator',redder:'Redder',onthaalmedewerker:'Onthaalmedewerker',toezichter:'Toezichter',hulp_coordinator_np:'Hulp Coörd. (niet bet.)',hulp_coordinator_p:'Hulp Coörd. (betalend)'}
const MNL=['Januari','Februari','Maart','April','Mei','Juni','Juli','Augustus','September','Oktober','November','December']
const ROLES=['lesgever','coordinator','redder','onthaalmedewerker','toezichter','hulp_coordinator_np','hulp_coordinator_p']
const RC={lesgever:['#dbeafe','#1e3a8a'],coordinator:['#d1fae5','#064e3b'],redder:['#fee2e2','#991b1b'],onthaalmedewerker:['#fef3c7','#92400e'],toezichter:['#f3e8ff','#6b21a8'],hulp_coordinator_np:['#f1f5f9','#475569'],hulp_coordinator_p:['#fef3c7','#713f12']}
const DAY_IDX={Maandag:0,Dinsdag:1,Woensdag:2,Donderdag:3,Vrijdag:4,Zaterdag:5,Zondag:6}

function uid(){return Date.now().toString(36)+Math.random().toString(36).slice(2,7)}
function euro(n){const v=parseFloat(n||0);return'€ '+(isNaN(v)?'0,00':v.toFixed(2).replace('.',','))}
// Bedrag van één prestatie, afgerond op de cent. Totalen zijn de som van deze afgeronde
// bedragen: zo klopt elk totaal altijd met de optelling van de regels (scherm én Excel).
// Zelfde afronding als euro() (toFixed): elk regelbedrag blijft dus exact wat het scherm
// altijd al toonde (bv. 33,33 × 1,5 = € 49,99).
const r2=v=>{const n=+(+v).toFixed(2);return isNaN(n)?0:n}
const amtOf=(rate,hours)=>r2((parseFloat(rate)||0)*(parseFloat(hours)||0))
// Jaarkeuze in Dashboard en Maandoverzicht: 2025 tot en met volgend jaar (minstens 2027).
const yearOpts=()=>{const y=+dateBE(new Date()).slice(0,4);const max=Math.max((isNaN(y)?2026:y)+1,2027);return Array.from({length:max-2025+1},(_,k)=>2025+k)}
// Uren leesbaar: 39.5 → '39,5'
const fmtH=h=>String(r2(h)).replace('.',',')
// ── Datumrekenwerk: ALTIJD in UTC ────────────────────────────────────────────
// Vroeger werd met lokale klokuren gerekend (setDate/getDay) en in UTC
// weggeschreven (toISOString). Bij de wissel zomer-/wintertijd schoof daardoor
// één uur over middernacht: 'vorige week' vanaf 26 okt gaf zondag 18 okt, en
// een dinsdagsessie in zo'n week kreeg een maandag als datum. Nu rekenen alle
// functies zuiver op kalenderdagen in UTC — tijdzone en zomertijd spelen geen rol.
const _pd=ds=>{const[y,m,d]=String(ds).slice(0,10).split('-').map(Number);return new Date(Date.UTC(y,m-1,d))}
const _fd=dt=>dt.toISOString().slice(0,10)
function addDays(ds,n){const dt=_pd(ds);dt.setUTCDate(dt.getUTCDate()+n);return _fd(dt)}
function getMon(ds){const day=_pd(ds).getUTCDay();return addDays(ds,day===0?-6:1-day)}
// ── Vaste app-tijdzone: België (Antwerpen) ───────────────────────────────────
// De app werkt ALTIJD in Belgische tijd, ongeacht waar de gebruiker zit (bv.
// Indonesië): 'vandaag', 'deze week', de standaardmaand, logboektijden en het
// datumfilter volgen Brussel — inclusief zomer-/wintertijd.
const APP_TZ='Europe/Brussels'
// Kalenderdatum (JJJJ-MM-DD) van een tijdstip, zoals het in België is
function dateBE(t=new Date()){const p={};new Intl.DateTimeFormat('en-GB',{timeZone:APP_TZ,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(t)).forEach(x=>{p[x.type]=x.value});return`${p.year}-${p.month}-${p.day}`}
function todayBE(){return dateBE(new Date())}
const fmtDateTimeBE=t=>{const d=new Date(t);return d.toLocaleDateString('nl-BE',{day:'numeric',month:'short',year:'numeric',timeZone:APP_TZ})+' '+d.toLocaleTimeString('nl-BE',{hour:'2-digit',minute:'2-digit',timeZone:APP_TZ})}
const fmtTimeBE=t=>new Date(t).toLocaleTimeString('nl-BE',{hour:'2-digit',minute:'2-digit',timeZone:APP_TZ})
function getDayDate(mon,dag){return addDays(mon,DAY_IDX[dag]||0)}
function fmtShort(ds){return _pd(ds).toLocaleDateString('nl-BE',{day:'numeric',month:'short',timeZone:'UTC'})}
function fmtDate(ds){return _pd(ds).toLocaleDateString('nl-BE',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})}

// ── Schoolvakanties en feestdagen ────────────────────────────────────────────
// Tijdens de Vlaamse schoolvakanties zijn er geen zwemlessen. De app toont dat
// (banner boven de week, label op de lesdag) en vraagt dan geen opvolging, maar
// rekent er NERGENS mee: uren ingeven en bevestigen blijft altijd mogelijk, en
// Herbereken, Datumcontrole en het Maandoverzicht kijken niet naar deze lijst.
// type 'vakantie' = schoolvakantie (geen les) · 'feestdag' = losse dag (les loopt
// gewoon door, enkel een subtiele melding op de lesdag).
// De lijst is aanpasbaar in de app (⚙ Planning bewerken → 🏖 Vakanties) en wordt
// dan bewaard onder 'sw_holidays'; zolang die rij niet bestaat geldt deze standaard.
const _H=(name,from,to,type='vakantie')=>({id:`std_${type[0]}_${from}`,name,from,to:to||from,type})
const DEFAULT_HOLIDAYS=[
  _H('Herfstvakantie','2026-11-02','2026-11-08'),
  _H('Wapenstilstand','2026-11-11',null,'feestdag'),
  _H('Kerstvakantie','2026-12-21','2027-01-03'),
  _H('Krokusvakantie','2027-02-08','2027-02-14'),
  _H('Paasvakantie','2027-03-29','2027-04-11'),
  _H('Dag van de Arbeid','2027-05-01',null,'feestdag'),
  _H('Hemelvaart','2027-05-06',null,'feestdag'),
  _H('Brugdag Hemelvaart','2027-05-07',null,'feestdag'),
  _H('Pinkstermaandag','2027-05-17',null,'feestdag'),
  _H('Zomervakantie','2027-07-01','2027-08-31'),
  _H('Herfstvakantie','2027-11-01','2027-11-07'),
  _H('Wapenstilstand','2027-11-11',null,'feestdag'),
  _H('Kerstvakantie','2027-12-27','2028-01-09'),
  _H('Krokusvakantie','2028-02-28','2028-03-05'),
  _H('Paasvakantie','2028-04-03','2028-04-16'),
  _H('Paasmaandag','2028-04-17',null,'feestdag'),
  _H('Dag van de Arbeid','2028-05-01',null,'feestdag'),
  _H('Hemelvaart','2028-05-25',null,'feestdag'),
  _H('Brugdag Hemelvaart','2028-05-26',null,'feestdag'),
  _H('Pinkstermaandag','2028-06-05',null,'feestdag'),
  _H('Zomervakantie','2028-07-01','2028-08-31'),
]
const _isYMD=s=>/^\d{4}-\d{2}-\d{2}$/.test(s||'')&&_fd(_pd(s))===s
// Maakt van opgeslagen data (of rommel) altijd een nette, gesorteerde lijst; ongeldige rijen vallen weg
const normHolidays=raw=>{
  const items=Array.isArray(raw)?raw:(Array.isArray(raw?.items)?raw.items:[])
  return items.filter(h=>h&&_isYMD(h.from)&&_isYMD(h.to)&&h.from<=h.to)
    .map(h=>({id:String(h.id||`h_${h.type==='feestdag'?'f':'v'}_${h.from}_${h.to}`),name:String(h.name||'').trim()||(h.type==='feestdag'?'Feestdag':'Vakantie'),from:h.from,to:h.to,type:h.type==='feestdag'?'feestdag':'vakantie'}))
    .sort((a,b)=>a.from.localeCompare(b.from)||a.to.localeCompare(b.to))
}
const holidayOn=(hs,date,type)=>(hs||[]).find(h=>h.type===type&&h.from<=date&&date<=h.to)||null
const vacationOn=(hs,date)=>holidayOn(hs,date,'vakantie')
const feestdagOn=(hs,date)=>holidayOn(hs,date,'feestdag')
// Schoolvakanties die (deels) in de week van maandag `week` vallen
const vacationsInWeek=(hs,week)=>{const end=addDays(week,6);return(hs||[]).filter(h=>h.type==='vakantie'&&h.from<=end&&h.to>=week)}
const fmtRange=h=>h.from===h.to?fmtShort(h.from):`${fmtShort(h.from)} – ${fmtShort(h.to)}`
// Leest een sessieduur in uren. Begrijpt '2u', '1u30', '1,5u', '1.25', '1,75', '90min', '2 uur'.
// Onleesbaar of buiten 0–12 uur → null.
function readDuur(s){
  if(typeof s==='number')return s>0&&s<=12?s:null
  const t=String(s??'').trim().toLowerCase().replace(/\s+/g,'').replace(',','.')
  if(!t)return null
  let m,v=null
  if((m=t.match(/^(\d+(?:\.\d+)?)(?:min|m)$/)))v=parseFloat(m[1])/60
  else if((m=t.match(/^(\d+)(?:uur|u|h)(\d{1,2})(?:min|m)?$/)))v=parseInt(m[1])+parseInt(m[2])/60
  else if((m=t.match(/^(\d+(?:\.\d+)?)(?:uur|u|h)?$/)))v=parseFloat(m[1])
  return v!==null&&isFinite(v)&&v>0&&v<=12?v:null
}
// Onleesbare duur in oude gegevens → 2 uur, zoals altijd. Nieuwe sessies met een
// onleesbare duur worden in het planningsvenster tegengehouden (zie saveSess).
function parseDuur(s){const v=readDuur(s);return v===null?2:v}
// Structureel standaarduur per persoon binnen een sessie (uit het planningssjabloon).
// Ingevuld en geldig → dat aantal uren; anders de sessieduur. Dit veld leeft op het
// lid in de planning en reist dus mee met de versieplanning: aanpassen in week X
// geldt vanaf week X en de toekomst, voorgaande weken behouden hun oude standaard.
const memberDefH=(m,duur)=>{const v=parseFloat(m?.defHours);return !isNaN(v)&&v>0?v:parseDuur(duur)}
function parseKey(key){const i1=key.indexOf('_'),i2=key.indexOf('_',i1+1),i3=key.indexOf('_',i2+1);const mk=key.slice(i3+1);const[name,memberRole]=mk.includes('|')?mk.split('|'):[mk,'lesgever'];return{wk:key.slice(0,i1),locId:key.slice(i1+1,i2),sessId:key.slice(i2+1,i3),mk,name,memberRole}}

const Z=(id,n,k,v,c,r,ib='',em='')=>({id,name:n,status:'zelfstandige',email:em,rates:{kids:k,volwassenen:v,coordinator:c||v,redder:r||0,onthaalmedewerker:12.5,toezichter:14,hulp_coordinator_np:0,hulp_coordinator_p:10},iban:ib})
const V=(id,n,k,v,c,r,o,ib='',em='')=>({id,name:n,status:'vrijwilliger',email:em,rates:{kids:k,volwassenen:v,coordinator:c||0,redder:r||0,onthaalmedewerker:o||0,toezichter:14,hulp_coordinator_np:0,hulp_coordinator_p:12.5},iban:ib})


// Migrate inst data from Supabase (old records may miss new fields)
// Tarief uit de database: een ingevuld getal (ook 0) blijft staan; alleen een
// ontbrekend of onleesbaar tarief krijgt de standaardwaarde.
const rateOr=(v,d)=>{if(v===null||v===undefined||v==='')return d;const n=parseFloat(v);return isNaN(n)||n<0?d:n}
function migrateInst(arr){
  return arr.map(i=>{
    const isZ=i.status==='zelfstandige'
    return{
      ...i,
      email:i.email||'',
      iban:i.iban||'',
      rates:{
        kids:i.rates?.kids||0,
        volwassenen:i.rates?.volwassenen||0,
        coordinator:i.rates?.coordinator||0,
        redder:i.rates?.redder||0,
        onthaalmedewerker:i.rates?.onthaalmedewerker||0,
        toezichter:rateOr(i.rates?.toezichter,14),
        hulp_coordinator_np:i.rates?.hulp_coordinator_np||0,
        hulp_coordinator_p:rateOr(i.rates?.hulp_coordinator_p,isZ?10:12.5),
      }
    }
  })
}

const INST=[
  Z('z1','Jasmin Husic',29,30,37,0,'BE57750664951835','jasmin.hsc@hotmail.com'),
  Z('z2','Jill Collier',20,20,0,20,'',''),
  Z('z3','Levi van Semang',34,34,35,0,'BE40001687961563','levi.vansemang@hotmail.com'),
  Z('z4','Liesse Eyckmans',34,35,0,0,'BE91973425950676','liesse26@hotmail.com'),
  Z('z5','Lieze Dhondt',29,30,0,0,'BE86 7340 7344 2850','lieze.dhondt@outlook.com'),
  Z('z6','Michiel Willems',29,35,0,0,'BE68651216778434','michiel.willems77@gmail.com'),
  Z('z7','Michael Paridaens',34,35,0,0,'BE05001450176975','michael_paridaens@hotmail.be'),
  Z('z8','Raf Plinke',34,35,35,0,'BE91 1430 6461 8976','raf.plinke@telenet.be'),
  Z('z9','Sami Baghouri',29,30,0,0,'BE96001757475605','sami.bswimming@gmail.com'),
  Z('z10','Ylana Longueville',32,35,0,25,'BE79063599760533','ylana.longueville@gmail.com'),
  Z('z11','Yosse Claessen',29,30,0,0,'BE21 0636 4896 5603','yosse.claesen@gmail.com'),
  V('v1','Abdellah Atrari Marzouk',20,30,0,0,0,'BE45 0635 3167 2189','abdellah.a7m@gmail.com'),
  V('v2','Abraham Zeresenay',20,30,0,0,0,'BE25 3631 9843 7182','abrahamkidane250@gmail.com'),
  V('v3','Amber Van Minnebruggen',20,30,0,0,0,'BE21 7506 9110 9503','amber.vanminnebruggen@telenet.be'),
  V('v4','Amber Willems',30,30,0,0,0,'BE94001706221714','willems_amber@hotmail.com'),
  V('v5','Ann Pauwels',30,30,0,0,0,'BE57293037168435','pauwelsann@gmail.com'),
  V('v6','Antonio Neto',30,30,30,10,0,'BE46001592442936','sobo.antonio@outlook.com'),
  V('v7','Arthur Demey',23,30,0,0,0,'',''),
  V('v8','Blerim B.',30,30,30,10,0,'','blerim.bacaj96@gmail.com'),
  V('v9','Bram Kruytzer',30,30,0,0,0,'BE60 7350 3645 1170','bram.kruijtzer@gmail.com'),
  V('v10','Bram Wegge',30,30,0,0,0,'BE02739014718840','bram.wegge@hotmail.com'),
  V('v11','Broes Geens',26,30,0,0,0,'BE30 7360 0994 6911','broes.geens@outlook.be'),
  V('v12','Bruno Engelen',30,30,30,0,0,'BE10 0635 3630 0204','engelen.bruno@gmail.com'),
  V('v13','Celine Vranckx',30,30,0,0,0,'BE34 7340 4046 6890','celinevrancx2002@gmail.com'),
  V('v14','Charlotte Van den Camp',20,30,0,0,0,'BE38736074972172','charlottevandencamp@outlook.com'),
  V('v15','Christophe Van Dyck',26,30,0,0,0,'BE19220034801212','vandyckchristophe@hotmail.com'),
  V('v16','Daan De Prins',23,30,0,0,0,'BE75001748468951','deprinsdaan@gmail.com'),
  V('v17','Damon van der Goten',30,30,30,0,0,'','damonvdgoten@gmail.com'),
  V('v18','Daphne Peeters',30,30,0,0,0,'BE54001645110397','daphne.peeters@hotmail.com'),
  V('v19','Deborah Bocken',23,30,0,0,0,'BE69973533194078','bockendeborah@gmail.com'),
  V('v20','Dries Cornette',20,30,0,0,0,'','dries.cornette@hotmail.com'),
  V('v21','Elia Schoonvliet',30,30,30,0,0,'BE55973133938644','elia.schoonvliet@hotmail.com'),
  V('v22','Emilia Nelissen',26,30,0,0,0,'BE95 0635 1680 8658','emilianelissen@hotmail.com'),
  V('v23','Flavio Claassen',26,30,0,0,0,'BE63063510993308','flavio.claassen@gmail.com'),
  V('v24',"Fleur D'heer",26,30,0,0,0,'BE54063621853897','dheer.fleur@gmail.com'),
  V('v25','Gerhele Hek',23,30,0,0,12.5,'BE85731055535606','damaiky2011@hotmail.com'),
  V('v26','Haroun Elkarmoudi',26,30,30,0,0,'BE37973499403928','haroun_elkarmoudi@hotmail.com'),
  V('v27','Ilijana Jeremic',20,30,0,0,0,'BE97 7370 4930 5749','ilijanajeremic8@gmail.com'),
  V('v28','Indy Visscher',30,30,0,0,0,'NL81RBRB0706338510','indy2305@kpnmail.nl'),
  V('v29','Isabel Buron',23,30,0,0,0,'NL88ABNA0540835862','isabel.smb22@gmail.com'),
  V('v30','Jelka Devriendt',30,30,0,0,0,'','jelka.steil@gmail.com'),
  V('v31','Jens Schoofs',23,30,0,10,0,'BE72 7360 2710 6716','jens.schoofs@gmail.com'),
  V('v32','Jill Maene',30,30,0,0,0,'BE48 9733 8134 5127','jillm@outlook.be'),
  V('v33','Julia Leenders',30,30,0,0,0,'BE66 7895 7321 4343','julia.maria.leenders@telenet.be'),
  V('v34','Kaya de Backer',30,30,30,0,0,'BE92737056849723','kaya.debacker@gmail.com'),
  V('v35','Keela Demeyer',30,30,0,0,0,'BE63973125476608','keela.demeyer@hotmail.com'),
  V('v36','Lana De Brueck',26,30,0,0,12.5,'BE13063556673739','lana.debrueck@gmail.com'),
  V('v37','Lili Boumans',20,20,0,20,0,'BE80734050854277','lili.boumans@skynet.be'),
  V('v38','Lotte De Rechter',23,30,0,0,0,'BE53063573737453','lottederechter@hotmail.com'),
  V('v39','Lukas Borghgraef',20,30,0,0,0,'BE58 9734 0044 9679','lukas.borghgraef@telenet.be'),
  V('v40','Maaike Verbeke',30,30,0,0,0,'BE69 7360 6222 6978','maaikeverbeke18@gmail.com'),
  V('v41','Marte Peeters',26,30,0,0,0,'BE70 0635 8590 8125','marte.peeters@icloud.com'),
  V('v42','Maya Arias',30,30,0,0,0,'BE34 7350 3700 6090','ariasmaya59@gmail.com'),
  V('v43','Mustafa Al Tuwaijari',20,20,0,20,0,'BE72 0636 0360 0016','mustafakamal.950s@gmail.com'),
  V('v44','Naomi Stabel',30,30,0,10,0,'BE51 9730 9572 2462','naomistabel@yahoo.com'),
  V('v45','Natascha VDS',30,30,0,0,0,'BE22063443999347','taschke@gmail.com'),
  V('v46','Nicolas Rottiers',20,30,0,0,12.5,'BE70 0635 8596 6325','nicolas.rottiers1@icloud.com'),
  V('v47','Niels Huybrechts',23,30,0,0,12.5,'BE65 0016 8439 5296','niels.huybrechts@hotmail.com'),
  V('v48','Robbe Van Rie',20,30,0,0,0,'BE87363170725494','robbevanrie.malderen@gmail.com'),
  V('v49','Soukaina Bounida',20,30,0,0,12.5,'BE75063695850551','soukainabounida2005@gmail.com'),
  V('v50','Sterre Rymenants',20,30,0,0,0,'BE28973351817620','rymenantsst@gmail.com'),
  V('v51','Swing Buytaert',20,30,0,0,0,'BE76 1431 0922 1495','swing2007@outlook.com'),
  V('v52','Tom Van den Bleeken',30,30,30,10,0,'BE04731026855231','tom_van_den_bleeken@hotmail.com'),
  V('v53','Ubi De Roey',30,30,0,0,0,'BE38 9731 1415 3472','ubideroey@gmail.com'),
  V('v54','Veerle Willems',20,30,0,0,0,'BE52001441139609','veerle.willems@gmail.com'),
  V('v55','Wally Schoofs',30,30,0,10,0,'BE94 7330 3245 4614','wally.schoofs@telenet.be'),
  V('v56','Wendy Dillen',26,30,30,0,0,'BE20320055860956','dillenwendy@hotmail.com'),
  V('v57','Younes Mazoud',23,30,0,0,0,'BE02063628589640','younes.mazoud@gmail.com'),
  V('v58','Kathleen Verbeke',23,30,0,0,0,'BE11731032793348','kathleen.verbeke@telenet.be'),
]

const NM=(n,r='lesgever')=>({name:n,role:r})
const mkS=(dag,type,duur,members,substitutes=[])=>({dag,type,duur,members,substitutes})
const SCHED=[
  {locId:'nachtegaal',name:'De Nachtegaal',stad:'Kontich',sessions:[mkS('Woensdag','kids','2u',[NM('Jens Schoofs'),NM('Wally Schoofs','redder')])]},
  {locId:'bessem',name:'Den Bessem',stad:'Mortsel',sessions:[
    mkS('Dinsdag','kids','2u',[NM('Amber Willems'),NM('Lili Boumans'),NM('Damon van der Goten'),NM('Gerhele Hek'),NM('Isabel Buron'),NM('Swing Buytaert'),NM('Veerle Willems'),NM('Younes Mazoud'),NM('Nicolas Rottiers'),NM('Lukas Borghgraef'),NM('Naomi Stabel'),NM('Marte Peeters'),NM('Ubi De Roey'),NM('Antonio Neto','redder'),NM('Bruno Engelen','coordinator'),NM('Blerim B.','coordinator'),NM('Soukaina Bounida','onthaalmedewerker')]),
    mkS('Dinsdag','volwassenen','2u',[NM('Antonio Neto','redder'),NM('Naomi Stabel')]),
  ]},
  {locId:'sorghvliedt',name:'Sorghvliedt',stad:'Hoboken',sessions:[
    mkS('Maandag','volwassenen','1u30',[NM('Michael Paridaens'),NM('Christophe Van Dyck')]),
    mkS('Dinsdag','kids','2u',[NM('Arthur Demey'),NM('Charlotte Van den Camp'),NM('Daan De Prins'),NM('Lana De Brueck'),NM('Maya Arias'),NM('Sterre Rymenants'),NM('Ilijana Jeremic'),NM('Raf Plinke','coordinator')]),
    mkS('Woensdag','kids','3u',[NM('Ann Pauwels'),NM('Jill Maene'),NM('Flavio Claassen'),NM('Lili Boumans'),NM('Yosse Claessen'),NM('Younes Mazoud'),NM('Tom Van den Bleeken','coordinator')]),
    mkS('Woensdag','volwassenen','1u',[NM('Flavio Claassen')]),
  ]},
  {locId:'plantin',name:'Plantin Moretus',stad:'Borgerhout',sessions:[
    mkS('Donderdag','kids','2u',[NM('Antonio Neto'),NM('Bruno Engelen'),NM('Kathleen Verbeke'),NM('Broes Geens'),NM('Jelka Devriendt'),NM('Abraham Zeresenay'),NM('Maaike Verbeke'),NM('Sami Baghouri'),NM('Ubi De Roey'),NM('Elia Schoonvliet','coordinator')]),
  ]},
  {locId:'grootschijn',name:'Groot Schijn',stad:'Deurne',sessions:[
    mkS('Maandag','kids','2u',[NM('Younes Mazoud'),NM('Dries Cornette'),NM('Jasmin Husic'),NM('Marte Peeters'),NM('Jens Schoofs'),NM('Maaike Verbeke'),NM('Ylana Longueville'),NM('Kaya de Backer','coordinator')]),
    mkS('Maandag','volwassenen','2u',[NM('Haroun Elkarmoudi')]),
    mkS('Dinsdag','kids','2u',[NM('Amber Van Minnebruggen'),NM('Kaya de Backer'),NM('Yosse Claessen'),NM('Wendy Dillen'),NM('Ylana Longueville'),NM('Jasmin Husic','coordinator')]),
    mkS('Dinsdag','volwassenen','2u',[NM('Jens Schoofs'),NM('Kaya de Backer')]),
    mkS('Woensdag','kids','2u',[NM('Robbe Van Rie'),NM("Fleur D'heer"),NM('Nicolas Rottiers'),NM('Sami Baghouri'),NM('Raf Plinke','coordinator')]),
    mkS('Donderdag','kids','2u30',[NM('Celine Vranckx'),NM('Emilia Nelissen'),NM('Bram Kruytzer'),NM('Kaya de Backer'),NM('Keela Demeyer'),NM('Julia Leenders'),NM('Levi van Semang','coordinator')]),
    mkS('Vrijdag','kids','2u',[NM('Damon van der Goten'),NM('Amber Van Minnebruggen'),NM('Sami Baghouri'),NM('Bram Wegge'),NM('Jens Schoofs')]),
  ]},
  {locId:'schinde',name:'De Schinde',stad:'Ekeren',sessions:[
    mkS('Donderdag','kids','1u30',[NM('Daphne Peeters'),NM('Robbe Van Rie'),NM('Jasmin Husic'),NM('Lotte De Rechter'),NM('Liesse Eyckmans'),NM('Ylana Longueville'),NM('Deborah Bocken'),NM('Blerim B.','coordinator'),NM('Mustafa Al Tuwaijari','redder')]),
  ]},
  {locId:'swimcube',name:'Swimcube LO',stad:'Linkeroever',sessions:[
    mkS('Maandag','kids','2u',[NM('Indy Visscher'),NM('Oihane','toezichter'),NM('Xenia','toezichter')]),
    mkS('Woensdag','kids','2u',[NM('Veerle Willems'),NM('Bram Kruytzer'),NM('Zoë','toezichter')]),
  ]},
]


// Stabiele sessIds op basis van locId+dag+type → veranderen NOOIT tussen deployments
function addStableIds(sched){
  return sched.map(loc=>{
    const counts={}
    return{...loc,sessions:loc.sessions.map(sess=>{
      const base=`${loc.locId}_${sess.dag}_${sess.type}`.toLowerCase().replace(/[^a-z0-9]/g,'')
      counts[base]=(counts[base]||0)+1
      const id=counts[base]>1?`${base}_${counts[base]}`:base
      return{...sess,id:sess.id&&!sess.id.match(/^[a-z][a-z0-9]{4,6}$/)?sess.id:id}
    })}
  })
}

// ── Versieplanning ───────────────────────────────────────────────────────────
// De planning wordt opgeslagen als versies, elk geldig vanaf een bepaalde week
// (maandag). Een wijziging in week X geldt voor week X en de toekomst; eerdere
// weken behouden de planning die toen gold. Zo blijven prestaties en
// herberekeningen van oude weken rekenen met de juiste (oude) planning.
const SCHED_EPOCH='2000-01-03' // maandag, ver vóór alle data — ingangsdatum van de eerste versie
const mkSchedVersions=locs=>({v:2,versions:[{from:SCHED_EPOCH,locs}]})
const migrateSchedData=raw=>{
  if(!raw)return null
  if(Array.isArray(raw))return mkSchedVersions(addStableIds(raw)) // oud (ongeversioneerd) formaat
  const vs=(raw.versions||[]).map(x=>({from:x.from,locs:addStableIds(x.locs||[])})).sort((a,b)=>a.from.localeCompare(b.from))
  return{v:2,versions:vs.length?vs:[{from:SCHED_EPOCH,locs:[]}]}
}
// De planning zoals die geldt in een bepaalde week: laatste versie met from <= week
const schedFor=(sv,week)=>{const vs=sv?.versions||[];let cur=vs[0]?.locs||[];for(const x of vs){if(x.from<=week)cur=x.locs;else break}return cur}
const latestLocs=sv=>{const vs=sv?.versions||[];return vs.length?vs[vs.length-1].locs:[]}
// De ingangsweek van de versie die in `week` actief is
const schedFromOf=(sv,week)=>{const vs=sv?.versions||[];let cur=vs[0]?.from||SCHED_EPOCH;for(const x of vs){if(x.from<=week)cur=x.from;else break}return cur}
// Nieuwe/bijgewerkte versie geldig vanaf `week`; latere versies blijven bestaan en winnen vanaf hun eigen ingangsweek
const upsertSchedVersion=(sv,week,locs)=>({v:2,versions:[...(sv?.versions||[]).filter(x=>x.from!==week),{from:week,locs}].sort((a,b)=>a.from.localeCompare(b.from))})

// Laatste kolom met knoppen blijft rechts staan wanneer een tabel horizontaal schuift.
const STK={position:'sticky',right:0,background:'inherit',boxShadow:'-8px 0 8px -8px rgba(15,33,51,0.25)'}
const S={
  inp:{padding:'7px 10px',border:'1px solid #e2e8f0',borderRadius:7,fontSize:13,fontFamily:'inherit',outline:'none',background:'#fff',color:'#0f172a'},
  td:{padding:'9px 14px',color:'#334155',verticalAlign:'middle'},
  th:{padding:'9px 14px',textAlign:'left',fontWeight:600,fontSize:11,textTransform:'uppercase',letterSpacing:'0.5px',color:'#94a3b8'},
  card:{background:'#fff',borderRadius:12,padding:20,border:'1px solid #e2e8f0',marginBottom:16},
  btnP:{background:'#0f2133',color:'#fff',border:'none',borderRadius:7,padding:'8px 18px',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'},
  btnS:{background:'#f1f5f9',color:'#334155',border:'none',borderRadius:7,padding:'8px 18px',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'},
  btnSm:{background:'#f1f5f9',color:'#334155',border:'none',borderRadius:6,padding:'4px 9px',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'},
  lbl:{display:'block',fontSize:11,fontWeight:600,color:'#64748b',marginBottom:4,textTransform:'uppercase',letterSpacing:'0.6px'},
}

const AC={
  sessie_bevestigd:{l:'Sessie bevestigd',c:'#16a34a',bg:'#dcfce7'},
  sessie_gewijzigd:{l:'Sessie gewijzigd',c:'#d97706',bg:'#fef3c7'},
  sessie_verwijderd:{l:'Sessie verwijderd',c:'#dc2626',bg:'#fee2e2'},
  sessie_planning:{l:'Planning gewijzigd',c:'#475569',bg:'#f1f5f9'},
  afwezig:{l:'Afwezig gemarkeerd',c:'#dc2626',bg:'#fee2e2'},
  aanwezig:{l:'Aanwezig gemarkeerd',c:'#16a34a',bg:'#dcfce7'},
  vervanger_ingevuld:{l:'Vervanger ingevuld',c:'#2563eb',bg:'#dbeafe'},
  vervanger_dashboard:{l:'Vervanger via dashboard',c:'#2563eb',bg:'#dbeafe'},
  uren_aangepast:{l:'Uren aangepast',c:'#f59e0b',bg:'#fef3c7'},
  notitie_vervanging:{l:'Notitie vervanging',c:'#64748b',bg:'#f1f5f9'},
  comm_status:{l:'Comm. status gewijzigd',c:'#7c3aed',bg:'#ede9fe'},
  comm_bevestigd:{l:'Communicatie ✓',c:'#7c3aed',bg:'#ede9fe'},
  comm_heropend:{l:'Vervanging heropend',c:'#d97706',bg:'#fef3c7'},
  lesgever_bewerkt:{l:'Lesgever bewerkt',c:'#0d9488',bg:'#ccfbf1'},
  lesgever_toegevoegd:{l:'Lesgever toegevoegd',c:'#0d9488',bg:'#ccfbf1'},
  lesgever_verwijderd:{l:'Lesgever verwijderd',c:'#dc2626',bg:'#fee2e2'},
  uren_toegevoegd:{l:'Uren toegevoegd',c:'#0d9488',bg:'#ccfbf1'},
  uren_verwijderd:{l:'Uren verwijderd',c:'#dc2626',bg:'#fee2e2'},
  notitie_toegevoegd:{l:'Notitie toegevoegd',c:'#475569',bg:'#f1f5f9'},
  notitie_verwijderd:{l:'Notitie verwijderd',c:'#dc2626',bg:'#fee2e2'},
  betaald:{l:'Betaald gemarkeerd',c:'#16a34a',bg:'#dcfce7'},
  export:{l:'Excel export',c:'#475569',bg:'#f1f5f9'},
  herberekening:{l:'Herberekening',c:'#7c3aed',bg:'#ede9fe'},
  sessie_ontgrendeld:{l:'Sessie ontgrendeld',c:'#d97706',bg:'#fef3c7'},
  datumcontrole:{l:'Datumcontrole',c:'#0891b2',bg:'#cffafe'},
  locatie_toegevoegd:{l:'Locatie toegevoegd',c:'#4f46e5',bg:'#e0e7ff'},
  locatie_hernoemd:{l:'Locatie hernoemd',c:'#4f46e5',bg:'#e0e7ff'},
  vakanties_gewijzigd:{l:'Vakanties gewijzigd',c:'#0369a1',bg:'#e0f2fe'},
}

const ii={...S.inp,width:'100%',padding:'8px 10px',boxSizing:'border-box'}

// ── Schrijf-synchronisatie ───────────────────────────────────────────────────
// Probleem: elke toetsaanslag schreef de volledige data naar Supabase, en de
// realtime-subscription paste ook onze EIGEN echo's weer toe → velden sprongen
// terug naar oudere waarden tijdens het typen.
// Oplossing: (1) eigen echo's herkennen en negeren, (2) getypte wijzigingen
// (sw_att) bufferen en pas 600ms na de laatste aanslag wegschrijven.
const _selfWrites={}   // key -> [{s: exacte JSON-string die we schreven, t: tijdstip}]
const _pending={}      // key -> {data, timer} — gebufferde write die nog moet vertrekken
const _recordSelf=(k,d)=>{const now=Date.now();(_selfWrites[k]=_selfWrites[k]||[]).push({s:JSON.stringify(d),t:now});_selfWrites[k]=_selfWrites[k].filter(x=>now-x.t<20000)}
const _isSelfEcho=(k,valueString)=>(_selfWrites[k]||[]).some(x=>x.s===valueString)
// Veiligheidsslot: zolang de gegevens niet minstens één keer VOLLEDIG en foutloos
// uit de database geladen zijn, schrijft de app NIETS weg. Anders kon een mislukte
// lading (traag netwerk, geblokkeerde verbinding) de echte data overschrijven met
// de ingebouwde standaardwaarden.
let _canWrite=false
let _onSaveError=null  // door App gezet: toont een melding als opslaan mislukt
const _KEY_LABEL={sw_log:'logboek',sw_sched:'planning',sw_att:'aanwezigheden/uren',sw_ent:'prestaties',sw_inst:'lesgevers',sw_comm:'communicatie',sw_notes:'notities',sw_paid:'betalingen',sw_unlocked:'ontgrendelde sessies',sw_conf:'bevestigde sessies',sw_holidays:'vakanties'}
const _reportSaveError=(k,e)=>{console.error('Opslaan mislukt:',k,e);if(_onSaveError)_onSaveError({what:_KEY_LABEL[k]||k,msg:e?.message||String(e)})}
const _flushKey=k=>{const p=_pending[k];if(!p)return Promise.resolve();clearTimeout(p.timer);delete _pending[k];if(!_canWrite)return Promise.resolve();_recordSelf(k,p.data);return dbSet(k,p.data).catch(e=>_reportSaveError(k,e))}
const _flushAll=()=>{Object.keys(_pending).forEach(k=>_flushKey(k))}
const DEBOUNCED_KEYS=['sw_att'] // alleen de "typ-intensieve" data bufferen; klikken blijven direct

// Vangnet: loopt er iets mis bij het tekenen van een tabblad, dan blijft de rest van
// de app (menu, andere tabbladen) werken in plaats van een wit scherm te tonen.
class ErrorBoundary extends React.Component{
  constructor(p){super(p);this.state={err:null}}
  static getDerivedStateFromError(err){return{err}}
  componentDidCatch(err,info){console.error('Schermfout:',err,info?.componentStack)}
  render(){
    if(!this.state.err)return this.props.children
    return(<div role="alert" style={{background:'#fff',border:'1px solid #fca5a5',borderRadius:12,padding:'22px 24px',maxWidth:620,margin:'30px auto'}}>
      <h2 style={{fontSize:17,fontWeight:700,margin:'0 0 8px',color:'#991b1b'}}>Dit tabblad kan niet getoond worden</h2>
      <p style={{fontSize:13.5,color:'#334155',lineHeight:1.55,margin:'0 0 10px'}}>Er liep iets mis bij het opbouwen van dit scherm. Door deze fout is er niets gewijzigd of gewist. De andere tabbladen blijven werken.</p>
      <p style={{fontSize:12,color:'#64748b',margin:'0 0 16px',wordBreak:'break-word'}}>Technische melding: {String(this.state.err?.message||this.state.err)}</p>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button onClick={()=>this.setState({err:null})} style={S.btnP}>Opnieuw proberen</button>
        <button onClick={()=>window.location.reload()} style={S.btnS}>Pagina herladen</button>
      </div>
    </div>)
  }
}
function SBadge({s}){const z=s==='zelfstandige';return <span style={{padding:'2px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:z?'#fef9c3':'#dbeafe',color:z?'#854d0e':'#1e40af'}}>{z?'Zelfstandige':'Vrijwilliger'}</span>}
function Title({t,s}){return <div style={{marginBottom:16}}><h2 style={{fontSize:20,fontWeight:700,color:'#0f172a',margin:'0 0 2px'}}>{t}</h2>{s&&<p style={{color:'#64748b',fontSize:13,margin:0}}>{s}</p>}</div>}
function TypeBadge({type}){return <span style={{padding:'2px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:'#dbeafe',color:'#1e3a8a'}}>{LL[type]||type}</span>}
function SPill({on,labelOn,labelOff,onClick}){return <button onClick={onClick} style={{padding:'4px 11px',borderRadius:20,border:'none',cursor:'pointer',fontWeight:600,fontSize:12,fontFamily:'inherit',background:on?'#dcfce7':'#fee2e2',color:on?'#166534':'#dc2626',whiteSpace:'nowrap'}}>{on?'✓ '+labelOn:'✗ '+labelOff}</button>}
function MetCard({label,val,color,sub}){return <div style={{background:'#fff',borderRadius:10,padding:'14px 16px',border:'1px solid #e2e8f0'}}><div style={{fontSize:11,color:'#64748b',marginBottom:5,fontWeight:600,textTransform:'uppercase',letterSpacing:'0.5px'}}>{label}</div><div style={{fontSize:30,fontWeight:800,color,lineHeight:1}}>{val}</div><div style={{fontSize:11,color:'#94a3b8',marginTop:3}}>{sub}</div></div>}

export default function App(){
  const [tab,setTab]=useState('dashboard')
  const [inst,setInst]=useState(INST)
  const [entries,setEntries]=useState([])
  const [sched,setSched]=useState(()=>mkSchedVersions(addStableIds(SCHED)))
  const [att,setAtt]=useState({})
  const [comm,setComm]=useState({})
  const [notes,setNotes]=useState([])
  const [paid,setPaid]=useState({})
  const [unlocked,setUnlocked]=useState([])
  const [syncing,setSyncing]=useState(false)
  const [lastSync,setLastSync]=useState(null)
  const [log,setLog]=useState([])
  const [username,setUsername]=useState('')
  const [nameInput,setNameInput]=useState('')
  const [conf,setConf]=useState([])
  const [holidays,setHolidays]=useState(DEFAULT_HOLIDAYS) // standaardlijst tot er een eigen lijst opgeslagen is
  const [loadState,setLoadState]=useState('loading') // 'loading' | 'ok' | 'error'
  const [loadErr,setLoadErr]=useState('')
  const [saveErr,setSaveErr]=useState('')

  // initial=true → eerste lading (of 'Opnieuw proberen'): bij een fout tonen we het foutscherm.
  // Anders (verversen vanuit Maandoverzicht) → de fout wordt doorgegeven aan de oproeper,
  // die al een melding toont; de bestaande gegevens op het scherm blijven staan.
  const loadAll=async(opts)=>{
    const initial=opts?.initial===true
    setSyncing(true)
    if(initial){setLoadState('loading');setLoadErr('')}
    try{
      const[i,e,sc,a,c,n,p,u,lg,cf,hol]=await Promise.all([dbGet('sw_inst'),dbGet('sw_ent'),dbGet('sw_sched'),dbGet('sw_att'),dbGet('sw_comm'),dbGet('sw_notes'),dbGet('sw_paid'),dbGet('sw_unlocked'),dbGet('sw_log'),dbGet('sw_conf'),dbGet('sw_holidays')])
      // Planning ontbreekt terwijl er wél andere gegevens zijn → verdacht (bv. rij onzichtbaar
      // door rechten). Dan NIET stilletjes de standaardplanning aanmaken.
      const freshDb=!sc&&!i&&!e
      if(!sc&&!freshDb)throw new Error('De planning ontbreekt in de database terwijl er wel andere gegevens zijn. Uit voorzorg wordt niets aangemaakt of overschreven.')
      // Pas hier is ALLES foutloos binnen → nu pas de schermgegevens vervangen.
      if(i)setInst(migrateInst(i))
      if(e)setEntries(e)
      if(a&&!_pending.sw_att)setAtt(a) // niet over een getypte wijziging heen die nog moet vertrekken
      if(c)setComm(c);if(n)setNotes(n);if(p)setPaid(p);if(u)setUnlocked(u)
      if(lg)setLog(lg)
      if(cf)setConf(cf)
      if(hol)setHolidays(normHolidays(hol)) // rij bestaat nog niet → standaardlijst blijft gelden (er wordt niets aangemaakt)
      let schedWrite=null
      if(sc){const m=migrateSchedData(sc);setSched(m);if(Array.isArray(sc))schedWrite=m}
      else{const ss=mkSchedVersions(addStableIds(SCHED));setSched(ss);schedWrite=ss} // gloednieuwe database
      _canWrite=true
      setLastSync(new Date())
      setLoadState('ok')
      // Planning omzetten naar het nieuwe formaat / aanmaken: lukt dat niet, dan is dat een
      // opslagfout (rode melding), geen laadfout — de gegevens zijn immers wel goed geladen.
      if(schedWrite){_recordSelf('sw_sched',schedWrite);dbSet('sw_sched',schedWrite).catch(err=>_reportSaveError('sw_sched',err))}
    }catch(err){
      console.error('Laden mislukt:',err)
      if(initial||!_canWrite){setLoadErr(err?.message||String(err));setLoadState('error')}
      else throw err
    }finally{
      setSyncing(false)
    }
  }

  useEffect(()=>{
    _onSaveError=msg=>setSaveErr(msg)
    try{const u=localStorage.getItem('sw_username');if(u)setUsername(u)}catch{}
    loadAll({initial:true})
    if(!supabase)return()=>{_onSaveError=null}
    const channel=supabase.channel('swimpay-rt').on('postgres_changes',{event:'*',schema:'public',table:'app_data'},({new:row})=>{
      if(!row||!row.id||typeof row.value!=='string')return // DELETE of onvolledige melding → negeren
      if(!_canWrite)return // eerste lading nog niet (goed) gebeurd — die haalt sowieso de nieuwste versie op
      if(_isSelfEcho(row.id,row.value))return // onze eigen schrijfactie die terugkaatst — negeren, anders springen velden terug
      if(_pending[row.id])return // we zijn zelf aan het typen op deze key; onze write vertrekt zo en overschrijft dit toch (last-write-wins)
      let v;try{v=JSON.parse(row.value)}catch{console.error('Ongeldige realtime-data voor',row.id);return}
      if(row.id==='sw_inst')setInst(migrateInst(v))
      else if(row.id==='sw_ent')setEntries(v)
      else if(row.id==='sw_sched')setSched(migrateSchedData(v))
      else if(row.id==='sw_att')setAtt(v)
      else if(row.id==='sw_comm')setComm(v)
      else if(row.id==='sw_notes')setNotes(v)
      else if(row.id==='sw_paid')setPaid(v)
      else if(row.id==='sw_unlocked')setUnlocked(v)
    else if(row.id==='sw_log')setLog(v)
    else if(row.id==='sw_conf')setConf(v)
      else if(row.id==='sw_holidays')setHolidays(normHolidays(v))
      setLastSync(new Date())
    }).subscribe()
    // Gebufferde writes altijd wegschrijven vóór de pagina verdwijnt/verbergt
    const flushOnHide=()=>{if(document.visibilityState==='hidden')_flushAll()}
    document.addEventListener('visibilitychange',flushOnHide)
    window.addEventListener('beforeunload',_flushAll)
    return()=>{supabase.removeChannel(channel);document.removeEventListener('visibilitychange',flushOnHide);window.removeEventListener('beforeunload',_flushAll);_flushAll();_onSaveError=null}
  },[])

  // Lokale state wordt ALTIJD meteen bijgewerkt (geen typvertraging).
  // sw_att (urenvelden e.d.) gaat gebufferd naar Supabase; al de rest direct.
  // Lukt het opslaan niet, dan verschijnt bovenaan een rode melding.
  const sv=async(k,d,fn)=>{
    if(!_canWrite){alert('⚠ De gegevens zijn nog niet (correct) geladen — er kan nog niets opgeslagen worden.');return}
    fn(d)
    if(DEBOUNCED_KEYS.includes(k)){
      if(_pending[k])clearTimeout(_pending[k].timer)
      _pending[k]={data:d,timer:setTimeout(()=>_flushKey(k),600)}
    }else{
      _recordSelf(k,d)
      try{await dbSet(k,d)}catch(e){_reportSaveError(k,e)}
    }
  }

  // Logboek: altijd eerst de actuele versie ophalen. Lukt dat niet, dan schrijven we
  // NIET (anders zou het volledige logboek vervangen worden door één regel).
  const addLog=async(action,description)=>{
    if(!_canWrite)return
    let user='Onbekend';try{user=localStorage.getItem('sw_username')||'Onbekend'}catch{}
    const entry={id:uid(),timestamp:new Date().toISOString(),user,action,description}
    try{
      const current=await dbGet('sw_log')||[]
      const newLog=[entry,...current].slice(0,2000)
      setLog(newLog)
      _recordSelf('sw_log',newLog)
      await dbSet('sw_log',newLog)
    }catch(e){_reportSaveError('sw_log',e)}
  }

  const confirmName=()=>{
    if(!nameInput.trim())return
    try{localStorage.setItem('sw_username',nameInput.trim())}catch{}
    setUsername(nameInput.trim())
  }
  const TABS=[{k:'dashboard',l:'Dashboard'},{k:'overzicht',l:'Overzicht lessen'},{k:'uren',l:'Uren invoeren'},{k:'maand',l:'Maandoverzicht'},{k:'notities',l:'Notities'},{k:'lsg',l:'Lesgevers'},{k:'logboek',l:'Logboek'}]

  return(
    <div style={{fontFamily:"system-ui,sans-serif",minHeight:'100vh',background:'#f8fafc'}}>
      <header style={{background:'#0f2133',display:'flex',alignItems:'center',height:52,paddingLeft:22,gap:2,position:'sticky',top:0,zIndex:50}}>
        <div style={{display:'flex',alignItems:'center',gap:8,marginRight:14}}>
          <div style={{width:5,height:24,background:'#2dd4bf',borderRadius:3}}/>
          <span style={{color:'#fff',fontWeight:700,fontSize:16}}>SwimPay</span>
        </div>
        {TABS.map(t=><button key={t.k} onClick={()=>{_flushAll();setTab(t.k)}} style={{padding:'0 12px',height:52,border:'none',cursor:'pointer',fontSize:12,fontWeight:500,fontFamily:'inherit',borderBottom:`2px solid ${tab===t.k?'#2dd4bf':'transparent'}`,background:'transparent',color:tab===t.k?'#2dd4bf':'rgba(255,255,255,0.55)'}}>{t.l}</button>)}
        <div style={{marginLeft:'auto',marginRight:14,display:'flex',alignItems:'center',gap:8}}>
          {syncing&&<span style={{fontSize:11,color:'#5eead4'}}>⟳ Sync...</span>}
          {lastSync&&!syncing&&<span style={{fontSize:11,color:'rgba(255,255,255,0.3)'}}>✓ {fmtTimeBE(lastSync)}</span>}
        </div>
      </header>
      {saveErr&&loadState==='ok'&&<div role="alert" style={{background:'#fef2f2',borderBottom:'2px solid #dc2626',color:'#991b1b',padding:'10px 26px',fontSize:13,display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
        <b>⚠ Opslaan mislukt ({saveErr.what}) — je laatste wijziging hieraan staat mogelijk NIET in de database.</b>
        <span style={{fontSize:12,opacity:0.85}}>{saveErr.msg}</span>
        <span style={{marginLeft:'auto',display:'flex',gap:8}}>
          <button onClick={()=>window.location.reload()} style={{...S.btnSm,background:'#dc2626',color:'#fff'}}>Pagina herladen</button>
          <button onClick={()=>setSaveErr('')} style={{...S.btnSm,background:'#fff',color:'#991b1b',border:'1px solid #fca5a5'}}>Sluiten</button>
        </span>
      </div>}
      {loadState!=='ok'&&<LoadScreen state={loadState} error={loadErr} onRetry={()=>loadAll({initial:true})}/>}
      {loadState==='ok'&&<main style={{padding:'22px 26px',maxWidth:1200,margin:'0 auto'}}>
        <ErrorBoundary key={tab}>
        {tab==='dashboard'&&<Dashboard sched={sched} att={att} inst={inst} comm={comm} entries={entries} unlocked={unlocked} conf={conf} holidays={holidays} onSaveComm={d=>sv('sw_comm',d,setComm)} onSaveAtt={d=>sv('sw_att',d,setAtt)} onSaveUnlocked={d=>sv('sw_unlocked',d,setUnlocked)} onSaveConf={d=>sv('sw_conf',d,setConf)} onLog={addLog}/>}
        {tab==='overzicht'&&<Overzicht sched={sched} inst={inst} entries={entries} att={att} unlocked={unlocked} conf={conf} holidays={holidays} onSaveHolidays={d=>sv('sw_holidays',{v:1,items:d},()=>setHolidays(d))} onSaveEntries={d=>sv('sw_ent',d,setEntries)} onSaveAtt={d=>sv('sw_att',d,setAtt)} onSaveSched={d=>sv('sw_sched',d,setSched)} onSaveUnlocked={d=>sv('sw_unlocked',d,setUnlocked)} onSaveConf={d=>sv('sw_conf',d,setConf)} onLog={addLog}/>}
        {tab==='uren'&&<Uren inst={inst} entries={entries} sched={sched} onSave={d=>sv('sw_ent',d,setEntries)} onLog={addLog}/>}
        {tab==='maand'&&<Maand inst={inst} entries={entries} paid={paid} sched={sched} att={att} conf={conf} onSavePaid={d=>sv('sw_paid',d,setPaid)} onRefresh={()=>loadAll()} onApplied={({entries:e,conf:c})=>{if(e)setEntries(e);if(c)setConf(c)}} onLog={addLog}/>}
        {tab==='notities'&&<Notities sched={sched} att={att} inst={inst} notes={notes} onSaveNotes={d=>sv('sw_notes',d,setNotes)} onLog={addLog}/>}
        {tab==='lsg'&&<Lesgevers inst={inst} onSave={d=>sv('sw_inst',d,setInst)} onLog={addLog}/>}
        {tab==='logboek'&&<Logboek log={log} username={username} onChangeUser={()=>{try{localStorage.removeItem('sw_username')}catch{};setUsername('');setNameInput('')}}/>}
        </ErrorBoundary>

      {/* Username modal */}
      {!username&&(
        <div style={{position:'fixed',inset:0,background:'rgba(10,20,35,0.82)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:1000,padding:20}}>
          <div style={{background:'#fff',borderRadius:14,padding:32,width:'100%',maxWidth:380,boxShadow:'0 20px 60px rgba(0,0,0,0.3)',textAlign:'center'}}>
            <div style={{fontSize:34,marginBottom:10}}>🏊</div>
            <h2 style={{fontSize:20,fontWeight:700,color:'#0f172a',margin:'0 0 6px'}}>SwimPay</h2>
            <p style={{fontSize:13,color:'#64748b',margin:'0 0 20px'}}>Wie ben jij? Je naam wordt gebruikt in het logboek.</p>
            <input autoFocus value={nameInput} onChange={e=>setNameInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')confirmName()}} placeholder="Jouw naam..." style={{...ii,padding:'10px 14px',fontSize:14,marginBottom:12,textAlign:'center'}}/>
            <button onClick={confirmName} disabled={!nameInput.trim()} style={{...S.btnP,width:'100%',padding:'10px',fontSize:14,opacity:nameInput.trim()?1:0.4}}>Doorgaan →</button>
          </div>
        </div>
      )}
      </main>}
    </div>
  )
}

// Laad-/foutscherm: zolang de gegevens niet volledig binnen zijn, tonen we geen
// (verouderde) standaardgegevens meer. Bij een fout ziet de gebruiker wat er mis
// is, met een knop om opnieuw te proberen en technische details om door te sturen.
function LoadScreen({state,error,onRetry}){
  const[slow,setSlow]=useState(false)
  const[copied,setCopied]=useState(false)
  useEffect(()=>{if(state!=='loading'){setSlow(false);return}const t=setTimeout(()=>setSlow(true),8000);return()=>clearTimeout(t)},[state])
  const details=`SwimPay laadfout\nTijd: ${new Date().toLocaleString('nl-BE')}\nFout: ${error||'—'}\nBrowser: ${navigator.userAgent}\nOnline: ${navigator.onLine?'ja':'nee'}`
  const copy=async()=>{try{await navigator.clipboard.writeText(details);setCopied(true);setTimeout(()=>setCopied(false),2000)}catch{window.prompt('Kopieer deze tekst:',details)}}
  if(state==='loading')return(
    <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'90px 20px',color:'#475569',textAlign:'center'}}>
      <div style={{fontSize:34,marginBottom:12}}>🏊</div>
      <div style={{fontSize:15,fontWeight:600}}>Gegevens laden…</div>
      {slow&&<div style={{fontSize:12,color:'#94a3b8',marginTop:8,maxWidth:380}}>Dit duurt langer dan normaal. Na 45 seconden zonder antwoord krijg je een foutmelding met meer uitleg.</div>}
    </div>
  )
  return(
    <div style={{maxWidth:560,margin:'60px auto',padding:'0 20px'}}>
      <div style={{background:'#fff',border:'1.5px solid #fca5a5',borderRadius:14,padding:26}}>
        <div style={{fontSize:30,marginBottom:8}}>⚠️</div>
        <h2 style={{fontSize:19,fontWeight:700,color:'#0f172a',margin:'0 0 6px'}}>De gegevens konden niet geladen worden</h2>
        <p style={{fontSize:13,color:'#475569',margin:'0 0 14px',lineHeight:1.5}}>Er is <b>niets gewijzigd</b> in de database. Meestal komt dit door de internetverbinding, een adblocker of een (werk/school)netwerk dat de database tegenhoudt.</p>
        <div style={{fontSize:12,background:'#fef2f2',color:'#991b1b',borderRadius:8,padding:'9px 11px',marginBottom:16,wordBreak:'break-word'}}>{error||'Onbekende fout'}</div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
          <button onClick={onRetry} style={{...S.btnP,padding:'9px 16px'}}>Opnieuw proberen</button>
          <button onClick={copy} style={{...S.btnSm,padding:'9px 14px',background:'#f1f5f9',color:'#334155'}}>{copied?'✓ Gekopieerd':'Foutmelding kopiëren'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── DASHBOARD ───────────────────────────────────────────────────────────────
function Dashboard({sched,att,inst,comm,entries,unlocked,conf,holidays,onSaveComm,onSaveAtt,onSaveUnlocked,onSaveConf,onLog}){
  const _tb=todayBE()
  const[viewMonth,setViewMonth]=useState(+_tb.slice(5,7)-1)
  const[viewYear,setViewYear]=useState(+_tb.slice(0,4))
  const[showDone,setShowDone]=useState(false)
  const[showVac,setShowVac]=useState(false)
  const inames=inst.map(i=>i.name).sort()

  const allAbsences=useMemo(()=>{
    const r=[]
    Object.keys(att).forEach(wk=>{Object.keys(att[wk]).forEach(locId=>{
      const loc=schedFor(sched,wk).find(l=>l.locId===locId);if(!loc)return
      Object.keys(att[wk][locId]).forEach(sessId=>{
        const sess=loc.sessions.find(s=>s.id===sessId);if(!sess)return
        const date=getDayDate(wk,sess.dag)
        Object.keys(att[wk][locId][sessId]).forEach(mk=>{
          const a=att[wk][locId][sessId][mk]
          const[name,memberRole]=mk.includes('|')?mk.split('|'):[mk,'lesgever']
          if(a.aanwezig===false){
            const key=`${wk}_${locId}_${sessId}_${mk}`
            r.push({key,name,memberRole,mk,locId,locName:loc.name,sessId,dag:sess.dag,type:sess.type,date,week:wk,sub:a.sub||'',note:a.note||''})
          }
        })
      })
    })})
    return r.sort((a,b)=>a.date.localeCompare(b.date))
  },[att,sched])

  const ms=`${viewYear}-${String(viewMonth+1).padStart(2,'0')}`
  // Afwezigheden op een dag in een schoolvakantie vragen geen opvolging (er is geen les):
  // ze staan standaard niet in de lijsten. Is de sessie toch met uren bevestigd, dan was er
  // wél les en blijft de vervanging gewoon zichtbaar. Niets wordt gewist — 'Toon' zet ze terug.
  const vacAbs=allAbsences.filter(a=>vacationOn(holidays,a.date)&&!entries.some(e=>e._sessRef===`${a.week}_${a.locId}_${a.sessId}`))
  const vacKeys=new Set(vacAbs.map(a=>a.key))
  const shownAbs=showVac?allAbsences:allAbsences.filter(a=>!vacKeys.has(a.key))
  const monthAbs=shownAbs.filter(a=>a.date.startsWith(ms))
  const commRows=shownAbs.filter(a=>!comm[a.key]?.done)
  const doneRows=shownAbs.filter(a=>comm[a.key]?.done)
  const getC=key=>comm[key]||{overeenkomst:false,contactOuders:false,niveaus:false,done:false}
  const setC=(key,patch)=>{
    const a=allAbsences.find(x=>x.key===key)
    const field=Object.keys(patch)[0]
    const val=Object.values(patch)[0]
    const labels={overeenkomst:'Overeenkomst',contactOuders:'Contact ouders',niveaus:'Niveaus'}
    onLog('comm_status',`${labels[field]||field} ${val?'✓ verzonden':'✗ teruggedraaid'} voor ${a?.name||'?'} @ ${a?.locName||'?'} (${fmtShort(a?.date||'')})`)
    onSaveComm({...comm,[key]:{...getC(key),...patch}})
  }
  const confirmC=key=>{const a=allAbsences.find(x=>x.key===key);onLog('comm_bevestigd',`Vervanging bevestigd: ${a?.name||'?'} @ ${a?.locName||'?'} (${a?.sub?'vervanger: '+a.sub:'geen vervanger'})`);onSaveComm({...comm,[key]:{...getC(key),done:true}})}
  const updateSub=(key,sub)=>{
    // Gebruik de velden uit het absence-object zelf i.p.v. parseKey (parseKey breekt op sessie-IDs met underscore)
    const a=allAbsences.find(x=>x.key===key);if(!a)return
    const next=JSON.parse(JSON.stringify(att))
    if(!next[a.week])next[a.week]={};if(!next[a.week][a.locId])next[a.week][a.locId]={};if(!next[a.week][a.locId][a.sessId])next[a.week][a.locId][a.sessId]={}
    next[a.week][a.locId][a.sessId][a.mk]={...(next[a.week][a.locId][a.sessId][a.mk]||{}),aanwezig:false,sub}
    onSaveAtt(next)
    // Als de vervanging al bevestigd was → reset naar open zodat ze herbekeken wordt
    const c=getC(key)
    if(c.done){onSaveComm({...comm,[key]:{...c,done:false}})}
    // Was de sessie zelf al bevestigd (entries of afgelast)? → ontgrendel zodat ze opnieuw bevestigd moet worden
    const ref=`${a.week}_${a.locId}_${a.sessId}`
    const wasConfirmed=entries.some(e=>e._sessRef===ref)||(conf||[]).includes(ref)
    if(wasConfirmed&&!unlocked.includes(ref)){
      onSaveUnlocked([...unlocked,ref])
      if((conf||[]).includes(ref))onSaveConf((conf||[]).filter(r=>r!==ref))
      onLog('sessie_ontgrendeld',`${a.locName} – ${a.dag} ${LL[a.type]||a.type} (${fmtShort(a.date)}) ontgrendeld na vervangingswijziging via dashboard — opnieuw bevestigen vereist`)
    }
  }
  const consec=useMemo(()=>{
    const g={};monthAbs.forEach(a=>{const k=`${a.name}||${a.memberRole||'lesgever'}||${a.locId}||${a.sessId}`;if(!g[k])g[k]={name:a.name,memberRole:a.memberRole,locName:a.locName,dag:a.dag,type:a.type,weeks:[],subs:[]};g[k].weeks.push(a.week);g[k].subs.push(a.sub)})
    return Object.values(g).filter(g=>{if(g.weeks.length<2)return false;const s=[...g.weeks].sort();for(let i=1;i<s.length;i++)if(addDays(s[i-1],7)===s[i])return true;return false}).sort((a,b)=>b.weeks.length-a.weeks.length)
  },[monthAbs])
  const single=useMemo(()=>{
    const g={};monthAbs.forEach(a=>{const k=`${a.name}||${a.memberRole||'lesgever'}||${a.locId}||${a.sessId}`;if(!g[k])g[k]={name:a.name,memberRole:a.memberRole,locName:a.locName,dag:a.dag,type:a.type,weeks:[],subs:[],notes:[]};g[k].weeks.push(a.week);g[k].subs.push(a.sub);g[k].notes.push(a.note||'')})
    return Object.values(g).filter(g=>g.weeks.length===1).sort((a,b)=>a.name.localeCompare(b.name))
  },[monthAbs])
  const commOpen=commRows.filter(a=>{const c=getC(a.key);return!c.overeenkomst||!c.contactOuders||!c.niveaus}).length

  return(<div>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:14}}>
      <Title t="Dashboard" s="Vervangingsbeheer, communicatie en contracten."/>
      <div style={{display:'flex',gap:8,alignItems:'center'}}>
        <select value={viewMonth} onChange={e=>setViewMonth(+e.target.value)} style={{...S.inp,padding:'6px 10px'}}>{MNL.map((m,i)=><option key={i} value={i}>{m}</option>)}</select>
        <select value={viewYear} onChange={e=>setViewYear(+e.target.value)} style={{...S.inp,width:82,padding:'6px 10px'}}>{yearOpts().map(y=><option key={y}>{y}</option>)}</select>
      </div>
    </div>
    <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:12,marginBottom:18}}>
      <MetCard label="Communicatie open" val={commOpen} color={commOpen>0?'#7c3aed':'#16a34a'} sub="overeenkomst/ouders/niveaus"/>
      <MetCard label="Opeenvolgende uitval" val={consec.length} color={consec.length>0?'#d97706':'#16a34a'} sub={MNL[viewMonth]}/>
      <MetCard label="Enkelvoudige afwezigheid" val={single.length} color="#475569" sub={MNL[viewMonth]}/>
    </div>

    {vacAbs.length>0&&<div style={{fontSize:12,color:'#075985',background:'#f0f9ff',border:'1px solid #bae6fd',borderRadius:8,padding:'7px 12px',marginBottom:14,display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
      <span>🏖 {vacAbs.length} afwezigheid{vacAbs.length===1?'':'en'} in een schoolvakantie {showVac?'worden nu meegeteld':'niet getoond: er is dan geen les, dus geen opvolging nodig'}.</span>
      <button onClick={()=>setShowVac(!showVac)} style={{...S.btnSm,marginLeft:'auto',background:'#fff',color:'#075985',border:'1px solid #bae6fd',fontSize:11}}>{showVac?'Verbergen':'Toon'}</button>
    </div>}

    {/* COMM TABLE */}
    <div style={S.card}>
      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:6}}>
        <div style={{width:4,height:20,background:'#7c3aed',borderRadius:2}}/>
        <h3 style={{fontSize:15,fontWeight:700,margin:0}}>Communicatie en contracten vervangingen</h3>
        <span style={{fontSize:12,color:'#64748b'}}>{commRows.length} open</span>
      </div>
      <p style={{fontSize:12,color:'#64748b',marginBottom:14}}>Alle 3 kolommen groen → rij bevestigen en verwijderen. Vervanger invullen synchroniseert naar Overzicht lessen.</p>
      {commRows.length===0?<p style={{color:'#94a3b8',fontSize:13,textAlign:'center',padding:'14px 0'}}>✓ Alles afgehandeld</p>:
        <div style={{overflowX:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
            <thead><tr style={{background:'#0f2133'}}>{['Datum','Dag','Locatie','Sessie','Afwezige','Vervanger','Overeenkomst','Contact ouders','Niveaus',''].map(h=><th key={h} style={{...S.th,color:'rgba(255,255,255,0.65)',padding:'9px 12px',...(h===''?STK:{})}}>{h}</th>)}</tr></thead>
            <tbody>{commRows.map((a,i)=>{
              const c=getC(a.key);const ok=c.overeenkomst&&c.contactOuders&&c.niveaus
              return(<tr key={a.key} style={{borderBottom:'1px solid #f1f5f9',background:i%2?'#fafcff':'#fff'}}>
                <td style={{...S.td,fontWeight:600,color:'#475569',whiteSpace:'nowrap'}}>{fmtShort(a.date)}{vacationOn(holidays,a.date)&&<span title={vacationOn(holidays,a.date).name} style={{marginLeft:5}}>🏖</span>}</td>
                <td style={S.td}>{a.dag}</td>
                <td style={{...S.td,fontWeight:500}}>{a.locName}</td>
                <td style={S.td}><TypeBadge type={a.type}/></td>
                <td style={{...S.td,fontWeight:600}}>{a.name}{a.memberRole&&a.memberRole!=='lesgever'&&<span style={{marginLeft:5,fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[a.memberRole]?.[0]||'#f1f5f9',color:RC[a.memberRole]?.[1]||'#475569',fontWeight:600}}>{a.memberRole}</span>}</td>
                <td style={{...S.td,minWidth:175}}>
                  <div style={{display:'flex',alignItems:'center',gap:5}}>
                    <input list={`sl-${i}`} value={a.sub} onChange={e=>updateSub(a.key,e.target.value)} onBlur={e=>{const v=e.target.value.trim();if(v)onLog('vervanger_dashboard',`Vervanger '${v}' via dashboard ingevuld voor ${a.name} @ ${a.locName} (${fmtShort(a.date)})`)}} placeholder="Naam vervanger..." title={a.sub&&!inames.includes(a.sub.trim())?'⚠ Deze naam staat niet in Lesgevers — er kunnen geen uren voor aangemaakt worden':''} style={{...S.inp,width:160,padding:'4px 8px',background:a.sub?(inames.includes(a.sub.trim())?'#f0fdf4':'#fef2f2'):'#fff8ed',borderColor:a.sub?(inames.includes(a.sub.trim())?'#86efac':'#dc2626'):'#fb923c',color:a.sub?(inames.includes(a.sub.trim())?'#166534':'#991b1b'):'#92400e'}}/>
                    <datalist id={`sl-${i}`}>{inames.map(n=><option key={n} value={n}/>)}</datalist>
                  </div>
                </td>
                <td style={{...S.td,whiteSpace:'nowrap'}}><SPill on={c.overeenkomst} labelOn="Verzonden" labelOff="Niet aangemaakt" onClick={()=>setC(a.key,{overeenkomst:!c.overeenkomst})}/></td>
                <td style={{...S.td,whiteSpace:'nowrap'}}><SPill on={c.contactOuders} labelOn="Verzonden" labelOff="Niet verzonden" onClick={()=>setC(a.key,{contactOuders:!c.contactOuders})}/></td>
                <td style={{...S.td,whiteSpace:'nowrap'}}><SPill on={c.niveaus} labelOn="Verzonden" labelOff="Niet doorgegeven" onClick={()=>setC(a.key,{niveaus:!c.niveaus})}/></td>
                <td style={{...S.td,whiteSpace:'nowrap',...STK}}>
                  <button onClick={()=>ok&&confirmC(a.key)} title={ok?'Bevestig':'Eerst alle 3 afvinken'} style={{padding:'5px 10px',borderRadius:7,border:'none',cursor:ok?'pointer':'not-allowed',fontWeight:600,fontSize:11,fontFamily:'inherit',background:ok?'#0f2133':'#f1f5f9',color:ok?'#2dd4bf':'#cbd5e1',whiteSpace:'nowrap'}}>
                    {ok?'✓ Bevestigen':'Wacht op alles'}
                  </button>
                </td>
              </tr>)
            })}</tbody>
          </table>
        </div>
      }
    </div>

    {/* BEVESTIGD */}
    {doneRows.length>0&&(
      <div style={{...S.card,padding:'14px 20px',marginBottom:16}}>
        <button onClick={()=>setShowDone(s=>!s)} style={{background:'none',border:'none',cursor:'pointer',display:'flex',alignItems:'center',gap:8,fontFamily:'inherit',padding:0,width:'100%'}}>
          <div style={{width:4,height:18,background:'#16a34a',borderRadius:2,flexShrink:0}}/>
          <span style={{fontSize:14,fontWeight:700,color:'#0f172a'}}>Bevestigde vervangingen</span>
          <span style={{fontSize:12,color:'#64748b',marginLeft:2}}>{doneRows.length} afgehandeld</span>
          <span style={{marginLeft:'auto',fontSize:13,color:'#94a3b8'}}>{showDone?'▲ Verbergen':'▼ Tonen'}</span>
        </button>
        {showDone&&<div style={{marginTop:12,overflowX:'auto'}}>
          <p style={{fontSize:12,color:'#64748b',marginBottom:10,margin:'0 0 10px'}}>Klik op "Heropenen" als een bevestigde vervanging toch nog gewijzigd moet worden.</p>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
            <thead><tr style={{background:'#f8fafc'}}>{['Datum','Dag','Locatie','Sessie','Afwezige','Vervanger',''].map(h=><th key={h} style={{...S.th,padding:'8px 12px'}}>{h}</th>)}</tr></thead>
            <tbody>{doneRows.map((a,i)=>(
              <tr key={a.key} style={{borderBottom:'1px solid #f8fafc',background:i%2?'#fafcff':'#fff'}}>
                <td style={{...S.td,color:'#64748b',fontSize:12,whiteSpace:'nowrap'}}>{fmtShort(a.date)}</td>
                <td style={S.td}>{a.dag}</td>
                <td style={{...S.td,fontWeight:500}}>{a.locName}</td>
                <td style={S.td}><TypeBadge type={a.type}/></td>
                <td style={{...S.td,fontWeight:600}}>{a.name}{a.memberRole&&a.memberRole!=='lesgever'&&<span style={{marginLeft:5,fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[a.memberRole]?.[0]||'#f1f5f9',color:RC[a.memberRole]?.[1]||'#475569',fontWeight:600}}>{a.memberRole}</span>}</td>
                <td style={S.td}>{a.sub?<span style={{padding:'2px 8px',borderRadius:20,fontSize:12,fontWeight:600,background:'#dcfce7',color:'#166534'}}>{a.sub}</span>:<span style={{color:'#94a3b8',fontSize:12}}>—</span>}</td>
                <td style={{...S.td,whiteSpace:'nowrap'}}>
                  <button onClick={()=>{onLog('comm_heropend',`Vervanging heropend voor ${a.name} @ ${a.locName} (${fmtShort(a.date)})`);onSaveComm({...comm,[a.key]:{...getC(a.key),done:false}})}} style={{...S.btnSm,background:'#fef3c7',color:'#92400e',fontSize:12}}>↩ Heropenen</button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>}
      </div>
    )}
        {/* CONSECUTIVE */}
    <div style={S.card}>
      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:6}}><div style={{width:4,height:20,background:'#d97706',borderRadius:2}}/><h3 style={{fontSize:15,fontWeight:700,margin:0}}>{`Opeenvolgende uitval — ${MNL[viewMonth]} ${viewYear}`}</h3></div>
      <p style={{fontSize:12,color:'#64748b',marginBottom:10}}>Meerdere weken op rij afwezig op dezelfde sessie.</p>
      {consec.length===0?<p style={{color:'#94a3b8',fontSize:13,textAlign:'center',padding:'10px 0'}}>✓ Geen opeenvolgende uitval</p>:
        <div style={{display:'flex',flexDirection:'column',gap:8}}>{consec.map((g,i)=>(
          <div key={i} style={{borderRadius:10,border:'2px solid #fcd34d',background:'#fffbeb',padding:'10px 14px',display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
            <div style={{minWidth:140}}><div style={{fontWeight:700,fontSize:14}}>{g.name}</div><div style={{fontSize:12,color:'#64748b'}}>{g.locName} · {g.dag}</div></div>
            <div style={{display:'flex',gap:5,flex:1,flexWrap:'wrap'}}>{g.weeks.map((w,j)=>({w,s:g.subs[j]})).sort((a,b)=>a.w.localeCompare(b.w)).map(({w,s},j)=>(
              <span key={j} style={{padding:'3px 9px',borderRadius:20,fontSize:12,fontWeight:600,background:s?'#dcfce7':'#fee2e2',color:s?'#166534':'#991b1b',border:`1px solid ${s?'#86efac':'#fca5a5'}`}}>
                {fmtShort(getDayDate(w,g.dag))} {s?'→ '+s:'⚠ open'}
              </span>
            ))}</div>
            <span style={{padding:'3px 9px',borderRadius:20,fontSize:12,fontWeight:700,background:'#fef3c7',color:'#d97706',whiteSpace:'nowrap'}}>{g.weeks.length}× afwezig</span>
          </div>
        ))}</div>
      }
    </div>

    {/* SINGLE */}
    {single.length>0&&<div style={S.card}>
      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}><div style={{width:4,height:20,background:'#94a3b8',borderRadius:2}}/><h3 style={{fontSize:15,fontWeight:700,margin:0}}>{`Enkelvoudige afwezigheid — ${MNL[viewMonth]} ${viewYear}`}</h3></div>
      <div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
        <thead><tr style={{borderBottom:'2px solid #f1f5f9'}}>{['Naam','Locatie','Dag','Sessie','Datum','Vervanger','Notitie'].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
        <tbody>{single.map((g,i)=>(<tr key={i} style={{borderBottom:'1px solid #f8fafc',background:i%2?'#fafcff':'#fff'}}>
          <td style={{...S.td,fontWeight:600}}>{g.name}{g.memberRole&&g.memberRole!=='lesgever'&&<span style={{marginLeft:5,fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[g.memberRole]?.[0]||'#f1f5f9',color:RC[g.memberRole]?.[1]||'#475569',fontWeight:600}}>{g.memberRole}</span>}</td><td style={S.td}>{g.locName}</td><td style={S.td}>{g.dag}</td><td style={S.td}><TypeBadge type={g.type}/></td>
          <td style={S.td}>{fmtShort(getDayDate(g.weeks[0],g.dag))}</td>
          <td style={S.td}>{g.subs[0]?<span style={{padding:'2px 8px',borderRadius:20,fontSize:12,fontWeight:600,background:'#dcfce7',color:'#166534'}}>{g.subs[0]}</span>:<span style={{padding:'2px 8px',borderRadius:20,fontSize:12,fontWeight:600,background:'#fee2e2',color:'#dc2626'}}>Geen</span>}</td>
          <td style={{...S.td,color:'#64748b',fontStyle:g.notes&&g.notes[0]?'normal':'italic',maxWidth:180,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={g.notes&&g.notes[0]?g.notes[0]:''}>{g.notes&&g.notes[0]?g.notes[0]:'—'}</td>
        </tr>))}</tbody>
      </table></div>
    </div>}
  </div>)
}

// ─── OVERZICHT LESSEN ────────────────────────────────────────────────────────
function Overzicht({sched,inst,entries,att,unlocked,conf,holidays,onSaveHolidays,onSaveEntries,onSaveAtt,onSaveSched,onSaveUnlocked,onSaveConf,onLog}){
  const thisMonday=getMon(todayBE())
  const[week,setWeek]=useState(thisMonday)
  const[loc,setLoc]=useState(()=>schedFor(sched,getMon(todayBE()))[0]?.locId||'')
  const[editMode,setEditMode]=useState(false)
  const[editId,setEditId]=useState(null)
  const[sf,setSf]=useState(null)
  const[saving,setSaving]=useState(false)
  const[nm,setNm]=useState('');const[ns,setNs]=useState('')
  const[hf,setHf]=useState(null)           // vakantielijst in bewerking (null = venster dicht)
  const[hfPast,setHfPast]=useState(false)  // ook afgelopen periodes tonen
  const weekVacs=vacationsInWeek(holidays,week) // schoolvakanties in de geselecteerde week
  const weekLocs=schedFor(sched,week)               // planning zoals die geldt in de geselecteerde week
  const curLoc=weekLocs.find(l=>l.locId===loc)
  const weekEnd=addDays(week,6)
  useEffect(()=>{if(!curLoc&&weekLocs.length)setLoc(weekLocs[0].locId)},[week,sched]) // locatie bestaat niet in deze versie → eerste kiezen

  // 4e parameter: het effectieve standaarduur (getal, via memberDefH) — een
  // duur-string ('2u') wordt voor de zekerheid ook nog begrepen.
  const getAtt=(sessId,name,role,def)=>{
    const mk=`${name}|${role||'lesgever'}`
    const b=att[week]?.[loc]?.[sessId]?.[mk]
    const defH=(typeof def==='number'?def:parseDuur(def)).toString()
    if(!b)return{aanwezig:true,sub:'',hours:defH,note:''}
    return{aanwezig:b.aanwezig!==false,sub:b.sub||'',hours:b.hours!==undefined?b.hours:defH,note:b.note||''}
  }
  const setMA=(sessId,name,role,def,patch)=>{
    const mk=`${name}|${role||'lesgever'}`
    const next=JSON.parse(JSON.stringify(att))
    if(!next[week])next[week]={};if(!next[week][loc])next[week][loc]={};if(!next[week][loc][sessId])next[week][loc][sessId]={}
    next[week][loc][sessId][mk]={...getAtt(sessId,name,role,def),...patch}
    onSaveAtt(next)
  }
  const sessRef=sessId=>`${week}_${loc}_${sessId}`
  const isConf=sessId=>entries.some(e=>e._sessRef===sessRef(sessId))||(conf||[]).includes(sessRef(sessId))
  const isUnlocked=sessId=>unlocked.includes(sessRef(sessId))

  const confirmSess=(sess)=>{
    if(!(sess.dag in DAY_IDX)){alert(`⚠ Deze sessie heeft een ongeldige dag ('${sess.dag||'leeg'}') en kan niet bevestigd worden — de datum zou verkeerd berekend worden.\nPas de sessie eerst aan via ⚙ Planning bewerken.`);return}
    const ref=sessRef(sess.id)
    const isRedo=isUnlocked(sess.id)
    const base=isRedo?entries.filter(e=>e._sessRef!==ref):entries
    const date=getDayDate(week,sess.dag),locName=curLoc.name,newE=[]
    // Validatie: namen die niet in Lesgevers staan zouden anders GELUIDLOOS geen uren krijgen
    const unknown=[]
    sess.members.forEach(m=>{
      const a=getAtt(sess.id,m.name,m.role,memberDefH(m,sess.duur))
      const h=parseFloat(a.hours||0)
      if(a.aanwezig!==false&&h>0&&!isNaN(h)&&!inst.find(i=>i.name===m.name))unknown.push(`${m.name}${m.role&&m.role!=='lesgever'?' ('+m.role+')':''}`)
      if(a.aanwezig===false&&a.sub&&a.sub.trim()&&h>0&&!isNaN(h)&&!inst.find(i=>i.name===a.sub.trim()))unknown.push(`${a.sub.trim()} (vervanger voor ${m.name})`)
    })
    if(unknown.length&&!window.confirm(`⚠ LET OP — deze namen staan niet in het tabblad Lesgevers en krijgen daarom GÉÉN uren in het maandoverzicht:\n\n• ${[...new Set(unknown)].join('\n• ')}\n\nControleer op typfouten of voeg de persoon eerst toe via Lesgevers.\n\nToch bevestigen ZONDER uren voor deze namen?`))return
    sess.members.forEach(m=>{
      const a=getAtt(sess.id,m.name,m.role,memberDefH(m,sess.duur))
      const lt=m.role==='lesgever'?sess.type:m.role
      if(a.aanwezig!==false&&parseFloat(a.hours||0)>0&&!isNaN(parseFloat(a.hours))){const f=inst.find(i=>i.name===m.name);if(f)newE.push({id:uid(),instId:f.id,date,loc:locName,lt,hours:parseFloat(a.hours)||0,note:'',_sessRef:ref})}
      else if(!a.aanwezig&&a.sub&&a.sub.trim()&&parseFloat(a.hours||0)>0&&!isNaN(parseFloat(a.hours))){const f=inst.find(i=>i.name===a.sub.trim());if(f)newE.push({id:uid(),instId:f.id,date,loc:locName,lt,hours:parseFloat(a.hours)||0,note:`Vervanger voor ${m.name}`,_sessRef:ref})}
    })
    const vac=vacationOn(holidays,date)
    if(vac&&newE.length){
      const totH=newE.reduce((s,e)=>s+e.hours,0)
      if(!window.confirm(`🏖 ${vac.name} (${fmtRange(vac)})\n\nOp ${sess.dag.toLowerCase()} ${fmtShort(date)} is er normaal geen zwemles. Bevestigen is dan niet nodig.\n\nJe staat op het punt ${newE.length} prestatie${newE.length===1?'':'s'} (${fmtH(totH)} uur in totaal) naar het maandoverzicht te sturen.\n\nOK = er was wél les, toch bevestigen · Annuleren = niets doen`))return
    }
    const nTxt=`${newE.length} prestatie${newE.length===1?'':'s'}`,hTxt=`${fmtH(newE.reduce((s,e)=>s+e.hours,0))} uur`
    // Les die nog moet plaatsvinden: bevestigen mag altijd, maar nooit per ongeluk.
    if(newE.length&&date>todayBE()){
      if(!window.confirm(`Deze les moet nog plaatsvinden: ${sess.dag.toLowerCase()} ${fmtShort(date)}.\n\nJe staat op het punt ${nTxt} (${hTxt} in totaal) naar het maandoverzicht te sturen voor een les in de toekomst.\n\nOK = toch bevestigen · Annuleren = niets doen`))return
    }
    if(newE.length){
      onSaveEntries([...base,...newE])
      if(isRedo){onSaveUnlocked(unlocked.filter(r=>r!==ref));onLog('sessie_gewijzigd',`${curLoc.name} – ${sess.dag} ${LL[sess.type]||sess.type} opnieuw bevestigd (${nTxt}, ${hTxt})`)}
      else onLog('sessie_bevestigd',`${curLoc.name} – ${sess.dag} ${LL[sess.type]||sess.type} bevestigd (${nTxt}, ${hTxt}, week ${fmtShort(week)})`)
      alert(`✓ ${nTxt} bevestigd (${hTxt})`)
    } else {
      // Sessie afgelast of iedereen op 0 uren → markeer als bevestigd zonder entries
      const newConf=[...(conf||[]).filter(r=>r!==ref),ref]
      onSaveConf(newConf)
      if(isRedo)onSaveUnlocked(unlocked.filter(r=>r!==ref))
      onLog('sessie_bevestigd',`${curLoc.name} – ${sess.dag} ${LL[sess.type]||sess.type} bevestigd (afgelast / 0 uren, week ${fmtShort(week)})`)
      alert('✓ Sessie bevestigd als afgelast (0 uren)')
    }
  }
  const handleWijzigen=sessId=>{
    const ref=sessRef(sessId)
    if(!unlocked.includes(ref))onSaveUnlocked([...unlocked,ref])
    if((conf||[]).includes(ref))onSaveConf((conf||[]).filter(r=>r!==ref))
  }

  // Planningswijziging = nieuwe versie geldig vanaf de geselecteerde week.
  // Eerdere weken behouden de oude planning (en dus de juiste prestaties/uitbetaling).
  const updLoc=u=>onSaveSched(upsertSchedVersion(sched,week,weekLocs.map(l=>l.locId===loc?{...l,...u}:l)))

  // ── Locatiebeheer ──────────────────────────────────────────────────────────
  // Hernoemen wijzigt ALLEEN de weergavenaam: het locId (de koppelsleutel naar
  // aanwezigheid, prestaties, refs en notities) blijft voor altijd hetzelfde,
  // dus niets raakt los. Net als elke planningswijziging geldt het vanaf de
  // geselecteerde week; voorgaande weken tonen en rekenen met de oude naam.
  const locSlug=n=>n.toLowerCase().replace(/[^a-z0-9]/g,'') // géén underscores: refs splitsen op '_'
  const allLocIds=()=>{const s=new Set();(sched?.versions||[]).forEach(v=>(v.locs||[]).forEach(l=>s.add(l.locId)));return s}
  const renameLoc=()=>{
    if(!curLoc)return
    const name=(window.prompt('Nieuwe naam voor deze locatie:',curLoc.name)||'').trim()
    if(!name)return
    const stadIn=window.prompt('Stad:',curLoc.stad||'')
    if(stadIn===null)return
    const stad=stadIn.trim()
    if(weekLocs.some(l=>l.locId!==loc&&l.name.toLowerCase()===name.toLowerCase())){alert('⚠ Er bestaat al een locatie met deze naam.');return}
    if(name===curLoc.name&&stad===(curLoc.stad||''))return
    onLog('locatie_hernoemd',`Locatie '${curLoc.name}' → '${name}'${stad!==(curLoc.stad||'')?` (stad: ${stad||'—'})`:''} — geldig vanaf week ${fmtShort(week)}; bestaande prestaties en aanwezigheid blijven via het locatie-ID gekoppeld`)
    updLoc({name,stad})
  }
  const addLocation=()=>{
    const name=(window.prompt('Naam van de nieuwe locatie:')||'').trim()
    if(!name)return
    if(weekLocs.some(l=>l.name.toLowerCase()===name.toLowerCase())){alert('⚠ Er bestaat al een locatie met deze naam.');return}
    const stad=(window.prompt('Stad:')||'').trim()
    let id=locSlug(name)||'locatie'
    const used=allLocIds()
    if(used.has(id)){let n=2;while(used.has(id+n))n++;id=id+n}
    onLog('locatie_toegevoegd',`Locatie toegevoegd: ${name}${stad?` (${stad})`:''} — geldig vanaf week ${fmtShort(week)}`)
    onSaveSched(upsertSchedVersion(sched,week,[...weekLocs,{locId:id,name,stad,sessions:[]}]))
    setLoc(id)
  }
  // ── Vakanties en feestdagen beheren ────────────────────────────────────────
  // Wijzigt enkel de lijst met periodes (banner/labels/opvolging). Prestaties,
  // aanwezigheden en de planning worden hier nooit door aangeraakt.
  const openHolidays=()=>{setHf(holidays.map(h=>({...h})));setHfPast(false)}
  const hfSet=(id,patch)=>setHf(f=>f.map(h=>h.id===id?{...h,...patch}:h))
  const hfAdd=type=>setHf(f=>[...f,{id:'h_'+uid(),name:'',from:'',to:'',type,_new:true}])
  const hfDel=id=>setHf(f=>f.filter(h=>h.id!==id))
  const hfReset=()=>{if(window.confirm('De lijst terugzetten naar de officiële Vlaamse schoolvakanties en feestdagen?\n\nEigen periodes en aanpassingen in dit venster gaan verloren. Er wordt pas iets bewaard als je daarna op Opslaan klikt.'))setHf(DEFAULT_HOLIDAYS.map(h=>({...h})))}
  const saveHolidays=()=>{
    const rows=hf.map(h=>({...h,name:(h.name||'').trim(),to:h.to||h.from}))
    const bad=rows.find(h=>!h.name||!_isYMD(h.from)||!_isYMD(h.to)||h.from>h.to)
    if(bad){alert(`⚠ Controleer de periode${bad.name?` '${bad.name}'`:''}: een naam en een geldige begin- en einddatum zijn verplicht, en de einddatum mag niet vóór de begindatum liggen.`);return}
    const next=normHolidays(rows.map(({_new,...h})=>h))
    const sig=l=>JSON.stringify(l.map(h=>[h.name,h.from,h.to,h.type]))
    if(sig(next)===sig(holidays)){setHf(null);return}
    onLog('vakanties_gewijzigd',`Vakanties en feestdagen aangepast: ${next.filter(h=>h.type==='vakantie').length} schoolvakanties, ${next.filter(h=>h.type==='feestdag').length} feestdagen`)
    onSaveHolidays(next)
    setHf(null)
  }
  const delS=id=>{const s=curLoc.sessions.find(x=>x.id===id);onLog('sessie_verwijderd',`Sessie verwijderd: ${s?.dag} ${LL[s?.type]||s?.type} @ ${curLoc.name} — geldig vanaf week ${fmtShort(week)}`);updLoc({sessions:curLoc.sessions.filter(s=>s.id!==id)})}
  const openEdit=sess=>{setSf({...sess,members:sess.members.map(m=>({...m})),substitutes:[...sess.substitutes]});setEditId(sess.id)}
  const openNew=()=>{setSf({dag:'',type:'kids',duur:'2u',members:[],substitutes:[]});setEditId('new')}
  const saveSess=()=>{
    if(!(sf.dag in DAY_IDX)){alert('⚠ Kies eerst een dag voor deze sessie.');return}
    if(readDuur(sf.duur)===null){alert(`⚠ De duur '${sf.duur||''}' kan niet gelezen worden.\n\nVul een duur in van hoogstens 12 uur, bijvoorbeeld 2u, 1u30, 1,5u of 90min.`);return}
    // Persoonlijke standaarduren normaliseren: geldig getal (0.25–12) → getal, anders veld weg (= sessieduur)
    const badDH=sf.members.filter(m=>{const s=String(m.defHours??'').trim();if(s==='')return false;const v=parseFloat(s);return isNaN(v)||v<=0||v>12})
    if(badDH.length&&!window.confirm(`⚠ Ongeldig standaarduur bij: ${badDH.map(m=>m.name).join(', ')} (moet tussen 0,25 en 12 liggen).\n\nOK = opslaan ZONDER persoonlijke standaard voor deze personen (sessieduur geldt) · Annuleren = terug naar het formulier`))return
    const normMembers=sf.members.map(m=>{const{defHours,...rest}=m;const v=parseFloat(String(defHours??'').trim());return !isNaN(v)&&v>0&&v<=12?{...rest,defHours:v}:rest})
    const sfN={...sf,members:normMembers}
    const dhTxt=normMembers.filter(m=>m.defHours!==undefined).map(m=>`${m.name} ${m.defHours}u`).join(', ')
    onLog('sessie_planning',(editId==='new'?`Nieuwe sessie toegevoegd: ${sfN.dag} ${LL[sfN.type]||sfN.type} @ ${curLoc?.name}`:`Sessie bewerkt: ${sfN.dag} ${LL[sfN.type]||sfN.type} @ ${curLoc?.name}`)+` — geldig vanaf week ${fmtShort(week)}`+(dhTxt?` — persoonlijke standaarduren: ${dhTxt}`:''))
    if(editId==='new'){const newId=`${loc}_${sfN.dag}_${sfN.type}`.toLowerCase().replace(/[^a-z0-9]/g,'');const idx=curLoc.sessions.filter(s=>s.id.startsWith(newId)).length;updLoc({sessions:[...curLoc.sessions,{...sfN,id:idx?`${newId}_${idx+1}`:newId}]})}else updLoc({sessions:curLoc.sessions.map(s=>s.id===editId?sfN:s)})
    setEditId(null);setSf(null);setNm('');setNs('')
  }
  const addM=()=>{const n=nm.trim();if(!n)return;if(!inames.includes(n)&&!window.confirm(`⚠ '${n}' staat niet in het tabblad Lesgevers.\nDeze persoon kan géén uren krijgen tot die daar is toegevoegd.\n\nToch toevoegen aan de planning?`))return;setSf(f=>({...f,members:[...f.members,{name:n,role:'lesgever'}]}));setNm('')}
  const delM=i=>setSf(f=>({...f,members:f.members.filter((_,j)=>j!==i)}))
  const setR=(i,r)=>setSf(f=>({...f,members:f.members.map((m,j)=>j===i?{...m,role:r}:m)}))
  const setDH=(i,v)=>setSf(f=>({...f,members:f.members.map((m,j)=>j===i?{...m,defHours:v}:m)}))
  const addSb=()=>{const n=ns.trim();if(!n)return;if(!inames.includes(n)&&!window.confirm(`⚠ '${n}' staat niet in het tabblad Lesgevers.\nAls vervanger kan deze persoon géén uren krijgen tot die daar is toegevoegd.\n\nToch toevoegen?`))return;setSf(f=>({...f,substitutes:[...f.substitutes,n]}));setNs('')}
  const delSb=i=>setSf(f=>({...f,substitutes:f.substitutes.filter((_,j)=>j!==i)}))
  const inames=inst.map(i=>i.name).sort()
  const TC={kids:['#dbeafe','#1e3a8a'],volwassenen:['#d1fae5','#065f46']}
  const sorted=curLoc?[...curLoc.sessions].sort((a,b)=>(DAY_IDX[a.dag]||0)-(DAY_IDX[b.dag]||0)):[]

  return(<div>
    <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:14,flexWrap:'wrap'}}>
      <div style={{display:'flex',alignItems:'center',gap:6,background:'#fff',border:'1px solid #e2e8f0',borderRadius:10,padding:'7px 12px'}}>
        <button onClick={()=>setWeek(getMon(addDays(week,-7)))} style={{...S.btnSm,fontSize:16,padding:'2px 9px'}}>‹</button>
        <div style={{textAlign:'center',minWidth:165}}><div style={{fontSize:13,fontWeight:700,color:'#0f172a'}}>Week {fmtShort(week)} – {fmtShort(weekEnd)}</div><div style={{fontSize:11,color:'#94a3b8'}}>{week.slice(0,4)}</div></div>
        <button onClick={()=>setWeek(getMon(addDays(week,7)))} style={{...S.btnSm,fontSize:16,padding:'2px 9px'}}>›</button>
        <button onClick={()=>setWeek(thisMonday)} style={{...S.btnSm,marginLeft:2,background:week===thisMonday?'#0f2133':'#f1f5f9',color:week===thisMonday?'#2dd4bf':'#475569',fontSize:11}}>Nu</button>
      </div>
      <div style={{marginLeft:'auto',display:'flex',gap:8}}>
        <button onClick={()=>setEditMode(!editMode)} style={{...S.btnSm,background:editMode?'#fef9c3':undefined,color:editMode?'#92400e':undefined}}>{editMode?'✓ Klaar':'⚙ Planning bewerken'}</button>
        {editMode&&<button onClick={openHolidays} title="Schoolvakanties en feestdagen beheren" style={{...S.btnSm,background:'#e0f2fe',color:'#075985'}}>🏖 Vakanties</button>}
        {editMode&&<button onClick={openNew} style={S.btnP}>+ Sessie</button>}
      </div>
    </div>
    <div style={{display:'flex',gap:6,marginBottom:14,flexWrap:'wrap'}}>{weekLocs.map(l=><button key={l.locId} onClick={()=>setLoc(l.locId)} style={{padding:'6px 12px',borderRadius:8,border:loc===l.locId?'none':'1px solid #e2e8f0',cursor:'pointer',fontSize:13,fontWeight:500,fontFamily:'inherit',background:loc===l.locId?'#0f2133':'#fff',color:loc===l.locId?'#2dd4bf':'#475569'}}>{l.name} <span style={{fontSize:11,opacity:0.5}}>{l.stad}</span>{editMode&&loc===l.locId&&<span onClick={e=>{e.stopPropagation();renameLoc()}} title="Naam/stad van deze locatie wijzigen (geldig vanaf deze week)" style={{marginLeft:7,cursor:'pointer',fontSize:12}}>✏</span>}</button>)}
    {editMode&&<button onClick={addLocation} title="Nieuwe locatie toevoegen (geldig vanaf deze week)" style={{padding:'6px 12px',borderRadius:8,border:'1px dashed #94a3b8',cursor:'pointer',fontSize:13,fontWeight:500,fontFamily:'inherit',background:'#f8fafc',color:'#475569'}}>+ Locatie</button>}</div>
    {weekVacs.map(v=><div key={v.id} role="status" style={{background:'#e0f2fe',border:'1px solid #7dd3fc',borderRadius:10,padding:'10px 14px',marginBottom:14,fontSize:13,color:'#075985',display:'flex',gap:8,alignItems:'baseline',flexWrap:'wrap'}}>
      <b style={{fontSize:14}}>🏖 {v.name}</b>
      <span>{fmtRange(v)} · geen zwemlessen</span>
      <span style={{fontSize:12,opacity:0.85}}>Uren ingeven of bevestigen is voor deze dagen niet nodig, maar blijft mogelijk als er toch les was.</span>
    </div>)}
    {curLoc&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(340px,1fr))',gap:13}}>
      {sorted.map(sess=>{
        const date=getDayDate(week,sess.dag);const tc=TC[sess.type]||['#f3e8ff','#4c1d95']
        const conf=isConf(sess.id)&&!isUnlocked(sess.id)
        const editing=isUnlocked(sess.id)
        const absCnt=sess.members.filter(m=>getAtt(sess.id,m.name,m.role,memberDefH(m,sess.duur)).aanwezig===false).length
        const vac=vacationOn(holidays,date)             // schoolvakantie → geen les, geen opvolging nodig
        const fd=vac?null:feestdagOn(holidays,date)     // losse feestdag → les loopt gewoon, enkel een melding
        const vacIdle=!!vac&&!conf&&!editing            // vakantiedag waar (nog) niets bevestigd is
        return(<div key={sess.id} style={{background:'#fff',borderRadius:12,border:`1.5px ${vacIdle?'dashed':'solid'} ${conf?'#86efac':editing?'#fbbf24':vacIdle?'#bae6fd':absCnt>0?'#fcd34d':'#e2e8f0'}`,overflow:'hidden'}}>
          {vac&&<div style={{padding:'4px 13px',background:'#e0f2fe',borderBottom:'1px solid #bae6fd',fontSize:11.5,color:'#075985',fontWeight:600}}>🏖 {vac.name} · geen les</div>}
          {fd&&<div style={{padding:'3px 13px',background:'#f8fafc',borderBottom:'1px solid #f1f5f9',fontSize:11,color:'#64748b'}}>📅 {fd.name} (feestdag)</div>}
          <div style={{padding:'9px 13px',display:'flex',justifyContent:'space-between',alignItems:'center',background:conf?'#f0fdf4':editing?'#fffbeb':vacIdle?'#f8fafc':absCnt>0?'#fffbeb':'#f8fafc',borderBottom:'1px solid #f1f5f9'}}>
            <div style={{display:'flex',alignItems:'center',gap:7,flexWrap:'wrap'}}>
              <span style={{fontWeight:700,fontSize:14}}>{sess.dag}</span>
              <span style={{fontSize:12,color:'#64748b'}}>{fmtShort(date)}</span>
              <span style={{padding:'2px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:tc[0],color:tc[1]}}>{LL[sess.type]||sess.type}</span>
              <span style={{fontSize:12,color:'#94a3b8',fontWeight:600}}>{sess.duur}</span>
              {absCnt>0&&!conf&&<span style={{fontSize:11,fontWeight:600,color:'#d97706',background:'#fef3c7',padding:'2px 6px',borderRadius:20}}>{absCnt} afwezig</span>}
              {conf&&<span style={{fontSize:11,color:'#16a34a',fontWeight:700}}>✓ bevestigd</span>}
              {editing&&<span style={{fontSize:11,color:'#d97706',fontWeight:700}}>✏ wijzigen</span>}
            </div>
            {editMode&&<div style={{display:'flex',gap:4}}><button onClick={()=>openEdit(sess)} style={S.btnSm}>✏</button><button onClick={()=>delS(sess.id)} style={{...S.btnSm,background:'#fee2e2',color:'#dc2626'}}>×</button></div>}
          </div>
          {!editMode&&sess.substitutes.length>0&&<div style={{padding:'4px 13px',background:'#fffbeb',borderBottom:'1px solid #fef3c7',fontSize:11,color:'#92400e'}}><b>Vervangers: </b>{sess.substitutes.join(', ')}</div>}
          <div style={{padding:'9px 13px'}}>
            {sess.members.map((m,i)=>{
              const a=getAtt(sess.id,m.name,m.role,memberDefH(m,sess.duur));const present=a.aanwezig!==false
              return(<div key={i} style={{marginBottom:7}}>
                <div style={{display:'flex',alignItems:'center',gap:5,flexWrap:'wrap',marginBottom:present?0:4}}>
                  {m.role!=='lesgever'&&<span style={{fontSize:10,padding:'1px 5px',borderRadius:20,background:RC[m.role]?.[0]||'#f1f5f9',color:RC[m.role]?.[1]||'#334155',fontWeight:600}}>{m.role}</span>}
                  <button onClick={()=>{
                    if(conf){alert('Deze sessie is al bevestigd.\nKlik op ✏ Wijzigen om aanpassingen te doen — daarna moet je opnieuw bevestigen.');return}
                    const sessDate=getDayDate(week,sess.dag)
                    const sessLabel=`${m.name}${m.role!=='lesgever'?' ('+m.role+')':''} – ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name} (${fmtShort(sessDate)})`
                    if(!present){
                      const hasSub=a.sub&&a.sub.trim()
                      const hasNote=a.note&&a.note.trim()
                      if(hasSub||hasNote){
                        const msg=`Vervanging voor ${m.name} verwijderen?`+(hasSub?`\n\nVervanger: ${a.sub}`:'')+(hasNote?`\nNotitie: ${a.note}`:'')+`\n\nDeze data gaat verloren.`
                        if(!window.confirm(msg))return
                      }
                      onLog('aanwezig',`${sessLabel} → terug aanwezig${hasSub?' (vervanger '+a.sub+' verwijderd)':''}`)
                      setMA(sess.id,m.name,m.role,memberDefH(m,sess.duur),{aanwezig:true,sub:'',note:'',hours:memberDefH(m,sess.duur).toString()})
                    } else {
                      onLog('afwezig',`${sessLabel} → afwezig gemarkeerd`)
                      setMA(sess.id,m.name,m.role,memberDefH(m,sess.duur),{aanwezig:false})
                    }
                  }} style={{padding:'4px 10px',borderRadius:20,border:'none',cursor:'pointer',fontWeight:600,fontSize:13,fontFamily:'inherit',background:present?'#dbeafe':'#fee2e2',color:present?'#1e3a8a':'#991b1b'}}>{m.name}</button>
                  <div style={{display:'flex',alignItems:'center',gap:3}}>
                    <input type="number" step="0.25" min="0" max="12" value={a.hours} disabled={conf} title={conf?'Sessie is bevestigd — klik ✏ Wijzigen om uren aan te passen':(m.defHours?`Persoonlijke standaard: ${memberDefH(m,sess.duur)}u (aanpassen via ⚙ Planning bewerken)`:'')} onWheel={e=>e.target.blur()} onChange={e=>setMA(sess.id,m.name,m.role,memberDefH(m,sess.duur),{hours:e.target.value})} onBlur={e=>{const h=parseFloat(e.target.value);if(!isNaN(h)&&h!==memberDefH(m,sess.duur))onLog('uren_aangepast',`Uren voor ${m.name} aangepast naar ${h}u op ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name}`)}} style={{...S.inp,width:50,textAlign:'center',padding:'3px 5px',background:conf?'#f1f5f9':present?'#fff':'#fff8ed',borderColor:present?'#e2e8f0':'#fb923c',opacity:conf?0.6:1,cursor:conf?'not-allowed':'auto'}}/>
                    <span style={{fontSize:11,color:'#94a3b8'}}>u</span>
                  </div>
                  {!present&&<input list={`sl-${sess.id}-${i}`} placeholder="Vervanger..." value={a.sub} disabled={conf} title={conf?'Sessie is bevestigd — klik ✏ Wijzigen om aan te passen':a.sub&&!inames.includes(a.sub.trim())?'⚠ Deze naam staat niet in Lesgevers — er kunnen geen uren voor aangemaakt worden':''} onChange={e=>setMA(sess.id,m.name,m.role,memberDefH(m,sess.duur),{sub:e.target.value})} onBlur={e=>{if(e.target.value.trim())onLog('vervanger_ingevuld',`Vervanger '${e.target.value.trim()}' ingevuld voor ${m.name}${m.role!=='lesgever'?' ('+m.role+')':''} op ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name} (${fmtShort(getDayDate(week,sess.dag))})`)}} style={{...S.inp,width:145,background:a.sub&&!inames.includes(a.sub.trim())?'#fef2f2':'#fff8ed',borderColor:a.sub?(inames.includes(a.sub.trim())?'#22c55e':'#dc2626'):'#fb923c',color:a.sub&&!inames.includes(a.sub.trim())?'#991b1b':'#92400e',padding:'3px 8px',opacity:conf?0.6:1,cursor:conf?'not-allowed':'auto'}}/>}
                  <datalist id={`sl-${sess.id}-${i}`}>{sess.substitutes.map(s=><option key={s} value={s}/>)}{inames.map(n=><option key={n} value={n}/>)}</datalist>
                </div>
                {!present&&<div style={{marginLeft:4,marginTop:4}}>
                  <input placeholder="Notitie voor vervanger (optioneel)..." value={a.note} disabled={conf} title={conf?'Sessie is bevestigd — klik ✏ Wijzigen om aan te passen':''} onChange={e=>setMA(sess.id,m.name,m.role,memberDefH(m,sess.duur),{note:e.target.value})} onBlur={e=>{if(e.target.value.trim())onLog('notitie_vervanging',`Notitie toegevoegd voor ${m.name} op ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name}: "${e.target.value.trim()}"`)}} style={{...S.inp,width:'100%',boxSizing:'border-box',padding:'4px 9px',fontSize:12,background:'#f8fafc',borderColor:'#e2e8f0',opacity:conf?0.6:1,cursor:conf?'not-allowed':'auto'}}/>
                </div>}
              </div>)
            })}
            {!editMode&&!conf&&!editing&&sess.members.length>0&&<button onClick={()=>{if(saving)return;setSaving(true);setTimeout(()=>setSaving(false),3000);confirmSess(sess)}} disabled={saving} title={vac?`${vac.name}: bevestigen is niet nodig. Was er toch les, dan kan je hier gewoon bevestigen.`:''} style={{...S.btnP,marginTop:7,width:'100%',background:saving?'#94a3b8':vac?'#fff':'#0d9488',color:vac&&!saving?'#0f766e':'#fff',border:vac&&!saving?'1px solid #99f6e4':'none',fontSize:12,padding:'6px',cursor:saving?'not-allowed':'pointer'}}>{saving?'Bezig...':vac?'Toch les? ✓ Bevestigen → Maandoverzicht':'✓ Bevestigen → Maandoverzicht'}</button>}
            {!editMode&&editing&&<button onClick={()=>{if(saving)return;setSaving(true);setTimeout(()=>setSaving(false),3000);confirmSess(sess)}} disabled={saving} style={{...S.btnP,marginTop:7,width:'100%',background:saving?'#94a3b8':'#d97706',fontSize:12,padding:'6px'}}>✓ Opnieuw bevestigen</button>}
            {!editMode&&conf&&<div style={{display:'flex',gap:8,marginTop:7,alignItems:'center'}}>{
              entries.some(e=>e._sessRef===sessRef(sess.id))
                ?<p style={{flex:1,fontSize:12,color:'#16a34a',margin:0,fontWeight:600,paddingTop:6}}>✓ Uren opgenomen</p>
                :<p style={{flex:1,fontSize:12,color:'#f59e0b',margin:0,fontWeight:600,paddingTop:6}}>✓ Bevestigd (afgelast)</p>
            }<button onClick={()=>handleWijzigen(sess.id)} style={{...S.btnSm,background:'#fef9c3',color:'#92400e',fontSize:12}}>✏ Wijzigen</button>
            </div>}
          </div>
        </div>)
      })}
    </div>}
    {hf&&(()=>{
      const today=todayBE()
      const isPast=h=>!h._new&&h.to&&h.to<today
      const nPast=hf.filter(isPast).length
      const rows=hf.filter(h=>hfPast||!isPast(h))
      const di={...S.inp,padding:'5px 7px',fontSize:12.5}
      return(<div style={{position:'fixed',inset:0,background:'rgba(10,20,35,0.72)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:999,padding:20}}>
        <div style={{background:'#fff',borderRadius:14,padding:24,width:'100%',maxWidth:660,maxHeight:'88vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,0.25)'}}>
          <h3 style={{fontSize:16,fontWeight:700,margin:'0 0 6px'}}>🏖 Schoolvakanties en feestdagen</h3>
          <p style={{fontSize:12,color:'#64748b',margin:'0 0 14px',lineHeight:1.5}}><b>Schoolvakantie</b>: geen zwemlessen. Boven de week staat een banner en er is geen opvolging nodig; bevestigen blijft mogelijk. <b>Feestdag</b>: de les loopt gewoon door, met een kleine melding op de lesdag. Deze lijst verandert niets aan prestaties, uren of de planning.</p>
          {nPast>0&&<button onClick={()=>setHfPast(!hfPast)} style={{...S.btnSm,fontSize:11,marginBottom:10}}>{hfPast?'Afgelopen periodes verbergen':`Toon ook ${nPast} afgelopen periode${nPast===1?'':'s'}`}</button>}
          {rows.length===0&&<p style={{fontSize:13,color:'#94a3b8',margin:'8px 0 12px'}}>Geen periodes. Voeg er hieronder een toe.</p>}
          {rows.map(h=><div key={h.id} style={{display:'flex',gap:6,marginBottom:6,alignItems:'center',flexWrap:'wrap',opacity:isPast(h)?0.6:1}}>
            <select value={h.type} onChange={e=>hfSet(h.id,e.target.value==='feestdag'?{type:'feestdag',to:h.from}:{type:'vakantie'})} style={{...di,width:128}}><option value="vakantie">Schoolvakantie</option><option value="feestdag">Feestdag</option></select>
            <input value={h.name} placeholder="Naam (bv. Krokusvakantie)" onChange={e=>hfSet(h.id,{name:e.target.value})} style={{...di,flex:1,minWidth:150}}/>
            <input type="date" aria-label="Van" value={h.from} onChange={e=>hfSet(h.id,h.type==='feestdag'||!h.to?{from:e.target.value,to:e.target.value}:{from:e.target.value})} style={di}/>
            {h.type==='vakantie'&&<><span style={{fontSize:12,color:'#94a3b8'}}>t.e.m.</span><input type="date" aria-label="Tot en met" value={h.to} min={h.from||undefined} onChange={e=>hfSet(h.id,{to:e.target.value})} style={di}/></>}
            <button onClick={()=>hfDel(h.id)} title="Deze periode verwijderen" style={{...S.btnSm,background:'#fee2e2',color:'#dc2626'}}>×</button>
          </div>)}
          <div style={{display:'flex',gap:8,marginTop:12,flexWrap:'wrap'}}>
            <button onClick={()=>hfAdd('vakantie')} style={S.btnSm}>+ Schoolvakantie</button>
            <button onClick={()=>hfAdd('feestdag')} style={S.btnSm}>+ Feestdag</button>
            <button onClick={hfReset} style={{...S.btnSm,marginLeft:'auto'}}>↺ Officiële kalender terugzetten</button>
          </div>
          <div style={{display:'flex',gap:8,justifyContent:'flex-end',marginTop:18}}>
            <button onClick={()=>setHf(null)} style={S.btnSm}>Annuleren</button>
            <button onClick={saveHolidays} style={S.btnP}>Opslaan</button>
          </div>
        </div>
      </div>)
    })()}
    {editId&&sf&&<div style={{position:'fixed',inset:0,background:'rgba(10,20,35,0.72)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:999,padding:20}}>
      <div style={{background:'#fff',borderRadius:14,padding:24,width:'100%',maxWidth:510,maxHeight:'88vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,0.25)'}}>
        <h3 style={{fontSize:16,fontWeight:700,margin:'0 0 14px'}}>{editId==='new'?'Nieuwe sessie':'Sessie bewerken'}</h3>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:10,marginBottom:13}}>
          <div><label style={S.lbl}>Dag</label><select value={sf.dag} onChange={e=>setSf(f=>({...f,dag:e.target.value}))} style={{...S.inp,width:'100%',borderColor:sf.dag?'#e2e8f0':'#dc2626'}}><option value="" disabled>— kies dag —</option>{Object.keys(DAY_IDX).map(d=><option key={d}>{d}</option>)}</select></div>
          <div><label style={S.lbl}>Type</label><select value={sf.type} onChange={e=>setSf(f=>({...f,type:e.target.value}))} style={{...S.inp,width:'100%'}}>{['kids','volwassenen'].map(t=><option key={t} value={t}>{LL[t]}</option>)}</select></div>
          <div><label style={S.lbl}>Duur</label><input value={sf.duur} onChange={e=>setSf(f=>({...f,duur:e.target.value}))} style={{...S.inp,width:'100%',boxSizing:'border-box',borderColor:readDuur(sf.duur)===null?'#dc2626':'#e2e8f0'}} placeholder="2u" aria-describedby="duur-uitleg"/><div id="duur-uitleg" style={{fontSize:11,marginTop:3,color:readDuur(sf.duur)===null?'#b91c1c':'#64748b'}}>{readDuur(sf.duur)===null?'Niet leesbaar. Bv. 2u, 1u30, 1,5u of 90min':`= ${fmtH(readDuur(sf.duur))} uur`}</div></div>
        </div>
        <label style={{...S.lbl,marginBottom:7}}>Lesgevers</label>
        {sf.members.length>0&&<div style={{fontSize:10.5,color:'#94a3b8',marginBottom:4}}>Uren-kolom = structureel standaarduur per persoon (leeg = sessieduur, {fmtH(parseDuur(sf.duur))}u) — geldt vanaf deze week en voor de toekomst</div>}
        {sf.members.map((m,i)=><div key={i} style={{display:'flex',gap:7,marginBottom:5,alignItems:'center'}}><span style={{flex:1,fontSize:13}}>{m.name}</span><input type="number" step="0.25" min="0.25" max="12" placeholder={parseDuur(sf.duur).toString()} value={m.defHours??''} onWheel={e=>e.target.blur()} onChange={e=>setDH(i,e.target.value)} title="Structureel standaarduur voor deze persoon. Leeg laten = sessieduur. Geldt vanaf de geselecteerde week en voor alle toekomstige weken." style={{...S.inp,width:54,textAlign:'center',padding:'4px 5px',background:(m.defHours!==undefined&&m.defHours!=='')?'#ecfeff':'#fff',borderColor:(m.defHours!==undefined&&m.defHours!=='')?'#67e8f9':'#e2e8f0'}}/><span style={{fontSize:11,color:'#64748b'}}>u</span><select value={m.role} onChange={e=>setR(i,e.target.value)} style={{...S.inp,width:'auto'}}>{ROLES.map(r=><option key={r}>{r}</option>)}</select><button onClick={()=>delM(i)} style={{...S.btnSm,background:'#fee2e2',color:'#dc2626'}}>×</button></div>)}
        <div style={{display:'flex',gap:7,marginBottom:13,marginTop:7}}><input list="il" value={nm} onChange={e=>setNm(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')addM()}} placeholder="Lesgever toevoegen..." style={{...S.inp,flex:1}}/><datalist id="il">{inames.map(n=><option key={n} value={n}/>)}</datalist><button onClick={addM} style={S.btnP}>+</button></div>
        <label style={{...S.lbl,marginBottom:7}}>Vervangers</label>
        <div style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:7}}>{sf.substitutes.map((s,i)=><span key={i} style={{display:'flex',alignItems:'center',gap:3,padding:'3px 9px',borderRadius:20,fontSize:12,background:'#fef9c3',color:'#713f12',border:'1px dashed #fbbf24'}}>{s}<button onClick={()=>delSb(i)} style={{background:'none',border:'none',cursor:'pointer',color:'#92400e',fontSize:12,padding:0,marginLeft:2}}>×</button></span>)}</div>
        <div style={{display:'flex',gap:7,marginBottom:16}}><input list="il" value={ns} onChange={e=>setNs(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')addSb()}} placeholder="Vervanger toevoegen..." style={{...S.inp,flex:1}}/><button onClick={addSb} style={S.btnP}>+</button></div>
        <div style={{display:'flex',gap:10,justifyContent:'flex-end'}}><button onClick={()=>{setEditId(null);setSf(null)}} style={S.btnS}>Annuleren</button><button onClick={saveSess} style={S.btnP}>Opslaan</button></div>
      </div>
    </div>}
  </div>)
}

// ─── UREN INVOEREN ────────────────────────────────────────────────────────────
function Uren({inst,entries,sched,onSave,onLog}){
  const today=todayBE()
  const[f,setF]=useState({instId:'',date:today,loc:'',lt:'kids',hours:'',note:''})
  const[ok,setOk]=useState(false);const[fm,setFm]=useState(today.slice(0,7));const[del,setDel]=useState(null)
  const locs=[...latestLocs(sched).map(l=>l.name),'Andere'] // live uit de planning: nieuwe/hernoemde locaties verschijnen hier automatisch
  const sorted=[...inst].sort((a,b)=>a.name.localeCompare(b.name))
  const gi=id=>inst.find(i=>i.id===id)
  const amt=e=>{const i=gi(e.instId);return i?amtOf(i.rates[e.lt],e.hours):0}
  const add=()=>{if(!f.instId||!f.date||!f.loc||!f.hours)return;const iname=sorted.find(x=>x.id===f.instId)?.name||'?';onLog('uren_toegevoegd',`${parseFloat(f.hours)}u ${LL[f.lt]||f.lt} toegevoegd voor ${iname} @ ${f.loc} (${f.date})`);onSave([{...f,id:uid(),hours:parseFloat(f.hours)},...entries]);setF(p=>({...p,instId:'',hours:'',note:''}));setOk(true);setTimeout(()=>setOk(false),2000)}
  const rows=entries.filter(e=>e.date&&e.date.startsWith(fm)).sort((a,b)=>b.date.localeCompare(a.date))
  const tot=r2(rows.reduce((s,e)=>s+amt(e),0))
  const pre=f.instId&&f.hours?amtOf(gi(f.instId)?.rates[f.lt],f.hours):null
  return(<div>
    <Title t="Uren invoeren" s="Manuele invoer — bevestigde uren via Overzicht lessen worden ook hier opgenomen."/>
    <div style={S.card}>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:12,marginBottom:12}}>
        <div><label style={S.lbl}>Lesgever</label><select value={f.instId} onChange={e=>setF(p=>({...p,instId:e.target.value}))} style={ii}><option value="">— Kies —</option><optgroup label="Zelfstandigen">{sorted.filter(i=>i.status==='zelfstandige').map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</optgroup><optgroup label="Vrijwilligers">{sorted.filter(i=>i.status==='vrijwilliger').map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</optgroup></select></div>
        <div><label style={S.lbl}>Datum</label><input type="date" value={f.date} onChange={e=>setF(p=>({...p,date:e.target.value}))} style={ii}/></div>
        <div><label style={S.lbl}>Locatie</label><select value={f.loc} onChange={e=>setF(p=>({...p,loc:e.target.value}))} style={ii}><option value="">— Kies —</option>{locs.map(l=><option key={l}>{l}</option>)}</select></div>
        <div><label style={S.lbl}>Lestype</label><select value={f.lt} onChange={e=>setF(p=>({...p,lt:e.target.value}))} style={ii}>{LT.map(t=><option key={t} value={t}>{LL[t]}</option>)}</select></div>
        <div><label style={S.lbl}>Uren</label><input type="number" step="0.25" min="0.25" max="12" placeholder="bv. 2" value={f.hours} onWheel={e=>e.target.blur()} onChange={e=>setF(p=>({...p,hours:e.target.value}))} style={ii}/></div>
        <div><label style={S.lbl}>Notitie</label><input type="text" placeholder="optioneel" value={f.note} onChange={e=>setF(p=>({...p,note:e.target.value}))} style={ii}/></div>
      </div>
      {pre!==null&&<div style={{background:'#f0fdf9',border:'1px solid #99f6e4',borderRadius:8,padding:'7px 12px',marginBottom:10,fontSize:13,color:'#0f766e'}}><b>{euro(pre)}</b> · €{gi(f.instId)?.rates[f.lt]}/u × {f.hours}u</div>}
      <button onClick={add} style={{...S.btnP,background:ok?'#16a34a':'#0f2133',minWidth:120}}>{ok?'✓ Toegevoegd!':'+ Toevoegen'}</button>
    </div>
    <div style={S.card}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
        <span style={{fontWeight:600,fontSize:14}}>{rows.length} invoer · <span style={{color:'#0d9488'}}>{euro(tot)}</span></span>
        <input type="month" value={fm} onChange={e=>setFm(e.target.value)} style={{...S.inp,padding:'6px 10px'}}/>
      </div>
      {rows.length===0?<p style={{textAlign:'center',color:'#94a3b8',padding:'20px 0',fontSize:13}}>Geen uren.</p>:
        <div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
          <thead><tr style={{borderBottom:'2px solid #f1f5f9'}}>{['Datum','Lesgever','Locatie','Type','Uren','Bedrag','Notitie',''].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((e,i)=>{const ins=gi(e.instId);return(<tr key={e.id} style={{borderBottom:'1px solid #f8fafc',background:i%2?'#fafcff':'#fff'}}>
            <td style={S.td}>{e.date}</td><td style={{...S.td,fontWeight:500}}>{ins?ins.name:'?'}</td><td style={S.td}>{e.loc}</td><td style={S.td}>{LL[e.lt]||e.lt}</td>
            <td style={{...S.td,fontWeight:600}}>{e.hours}u</td><td style={{...S.td,fontWeight:600,color:'#0d9488'}}>{euro(amt(e))}</td>
            <td style={{...S.td,color:'#94a3b8',maxWidth:120,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{e.note||'—'}</td>
            <td style={S.td}>{del===e.id?<span style={{display:'flex',gap:4}}><button onClick={()=>{onLog('uren_verwijderd',`${e.hours}u ${LL[e.lt]||e.lt} verwijderd voor ${gi(e.instId)?.name||'?'} @ ${e.loc} (${e.date})`);onSave(entries.filter(x=>x.id!==e.id));setDel(null)}} style={{...S.btnSm,background:'#fee2e2',color:'#dc2626'}}>Ja</button><button onClick={()=>setDel(null)} style={S.btnSm}>Nee</button></span>:<button onClick={()=>setDel(e.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#cbd5e1',fontSize:17,padding:'0 4px'}}>×</button>}</td>
          </tr>)})}
          </tbody>
        </table></div>
      }
    </div>
  </div>)
}

// ─── MAANDOVERZICHT ───────────────────────────────────────────────────────────
function Maand({inst,entries,paid,sched,att,conf,onSavePaid,onRefresh,onApplied,onLog}){
  const _tb=todayBE();const[mo,setMo]=useState(+_tb.slice(5,7)-1);const[yr,setYr]=useState(+_tb.slice(0,4));const[expanded,setExpanded]=useState({})
  const[herberekend,setHerberekend]=useState(false)
  const[busy,setBusy]=useState(false)
  // Verversen na een geslaagde schrijfactie: mislukt dat, dan is de wijziging WEL bewaard
  // (en al in het scherm verwerkt via onApplied) — enkel een melding, geen "niets gewijzigd".
  const safeRefresh=async()=>{try{await onRefresh()}catch(e){console.error('Verversen mislukt:',e);alert('ℹ De wijziging is opgeslagen, maar de gegevens konden daarna niet ververst worden. Herlaad de pagina om zeker de nieuwste versie te zien.\n\n('+(e?.message||e)+')')}}
  const failMsg=(what,err,wrote)=>`⚠ ${what} mislukt: ${err?.message||err}\n`+(wrote?'Let op: een deel van de wijziging is mogelijk al opgeslagen. Herlaad de pagina en controleer het maandoverzicht.':'Er is niets gewijzigd.')

  // Datumcontrole: spoort prestaties op waarvan de datum niet klopt met de planning
  // van die week — bv. entries van een (intussen verwijderde) spooksessie, of van
  // een sessie met ongeldige dag (die stil op maandag gedateerd werd).
  const handleDatumcontrole=async()=>{
    if(busy)return
    setBusy(true)
    try{
      const[fe,fs]=await Promise.all([dbGet('sw_ent'),dbGet('sw_sched')])
      const cEnt=fe||entries||[]
      const sv2=migrateSchedData(fs||sched)
      const ms2=`${yr}-${String(mo+1).padStart(2,'0')}`
      const nmOf=id=>inst.find(i=>i.id===id)?.name||'?'
      const ghosts=[],mismatch=[],badDay=[],badWeek=[]
      cEnt.filter(e=>e._sessRef&&e.date&&e.date.startsWith(ms2)).forEach(e=>{
        const wk=e._sessRef.slice(0,10)
        const rest=e._sessRef.slice(11)
        const us=rest.indexOf('_')
        const locId=rest.slice(0,us),sessId=rest.slice(us+1)
        const locObj=schedFor(sv2,wk).find(l=>l.locId===locId)
        const sess=locObj?.sessions.find(s=>s.id===sessId)
        const line=`${e.date} · ${e.loc} · ${nmOf(e.instId)} · ${e.hours}u ${LL[e.lt]||e.lt} · ${euro(amtOf(inst.find(i=>i.id===e.instId)?.rates?.[e.lt],e.hours))}`
        if(getMon(wk)!==wk){badWeek.push({e,line:`${line} — hangt aan week '${wk}' (geen maandag; datum mogelijk 1 dag verschoven)`});return}
        if(!locObj||!sess){ghosts.push({e,line});return}
        if(!(sess.dag in DAY_IDX)){badDay.push({e,line:`${line} — sessie-dag '${sess.dag||'leeg'}' is ongeldig`});return}
        const expect=getDayDate(wk,sess.dag)
        if(expect!==e.date)mismatch.push({e,line:`${line} → hoort op ${fmtShort(expect)} (${sess.dag})`})
      })
      // Dubbele sessies (zelfde locatie+dag+type) in de planningsversies van deze maand
      const dupes=new Set()
      const mondays2=[];const lastD=new Date(yr,mo+1,0).getDate()
      for(let m=getMon(`${ms2}-01`);m<=`${ms2}-${String(lastD).padStart(2,'0')}`;m=addDays(m,7))mondays2.push(m)
      mondays2.forEach(wk=>schedFor(sv2,wk).forEach(l=>{
        const cnt={}
        l.sessions.forEach(s=>{const k=`${l.name} · ${s.dag} ${LL[s.type]||s.type}`;cnt[k]=(cnt[k]||0)+1})
        Object.entries(cnt).forEach(([k,c])=>{if(c>1)dupes.add(`${k} staat ${c}× in de planning (week ${fmtShort(wk)})`)})
      }))
      if(!ghosts.length&&!mismatch.length&&!badDay.length&&!badWeek.length&&!dupes.size){
        alert(`✓ Datumcontrole ${MNL[mo]} ${yr}: geen afwijkingen gevonden.\nAlle sessie-prestaties van deze maand kloppen met de planning van hun week.`)
        return
      }
      const parts=[`DATUMCONTROLE ${MNL[mo].toUpperCase()} ${yr}`]
      if(ghosts.length)parts.push(`\n👻 SPOOKPRESTATIES — de sessie bestaat niet (meer) in de planning van die week:\n${ghosts.map(g=>'  '+g.line).join('\n')}`)
      if(mismatch.length)parts.push(`\n📅 VERKEERDE DATUM — sessie bestaat, maar de datum klopt niet met de sessie-dag:\n${mismatch.map(m2=>'  '+m2.line).join('\n')}\n  → Druk op 🔄 Herbereken om deze datums te corrigeren.`)
      if(badWeek.length)parts.push(`\n📆 VERKEERDE WEEK — prestatie hangt aan een week die niet op maandag begint (zomer-/wintertijdbug):\n${badWeek.map(b=>'  '+b.line).join('\n')}\n  → Controleer de datum; corrigeer manueel via 'Uren invoeren' indien nodig.`)
      if(badDay.length)parts.push(`\n⚠ ONGELDIGE SESSIE-DAG:\n${badDay.map(b=>'  '+b.line).join('\n')}\n  → Pas de dag van deze sessie aan via ⚙ Planning bewerken.`)
      if(dupes.size)parts.push(`\n⚠ DUBBELE SESSIES IN PLANNING (risico op dubbele uitbetaling):\n${[...dupes].map(d=>'  '+d).join('\n')}`)
      if(!ghosts.length){alert(parts.join('\n'));return}
      const tot=r2(ghosts.reduce((s,g)=>s+amtOf(inst.find(i=>i.id===g.e.instId)?.rates?.[g.e.lt],g.e.hours),0))
      parts.push(`\n────────────\nWil je de ${ghosts.length} spookprestatie(s) hierboven (samen ${euro(tot)}) VERWIJDEREN?\n\n⚠ Controleer eerst of de uren écht niet gepresteerd zijn — is er wél gewerkt maar op een andere datum, verwijder ze dan ook en zet ze correct terug via 'Uren invoeren'.\n\nOK = verwijderen · Annuleren = niets wijzigen`)
      if(!window.confirm(parts.join('\n')))return
      const delIds=new Set(ghosts.map(g=>g.e.id))
      const finalEnt=cEnt.filter(e=>!delIds.has(e.id))
      _recordSelf('sw_ent',finalEnt)
      await dbSet('sw_ent',finalEnt)
      onApplied({entries:finalEnt}) // scherm meteen bijwerken, ook als verversen straks mislukt
      onLog('datumcontrole',`Datumcontrole ${MNL[mo]} ${yr}: ${ghosts.length} spookprestatie(s) verwijderd (${euro(tot)}): ${ghosts.map(g=>`${nmOf(g.e.instId)} ${g.e.date} ${g.e.hours}u`).join('; ')}`)
      await safeRefresh()
      alert(`✓ ${ghosts.length} spookprestatie(s) verwijderd. Controleer het maandoverzicht en vul waar nodig correcte uren aan via 'Uren invoeren'.`)
    }catch(err){
      console.error('Datumcontrole mislukt:',err)
      alert(failMsg('Datumcontrole',err,false)) // enige schrijfactie is de laatste stap vóór onApplied
    }finally{
      setBusy(false)
    }
  }

  // Echte herberekening: alle BEVESTIGDE sessies van de gekozen maand worden opnieuw
  // opgebouwd uit de actuele aanwezigheidsdata (att) + planning + tarieven.
  // - Manuele invoer (entries zonder _sessRef) wordt NOOIT aangeraakt.
  // - Nooit-bevestigde sessies blijven buiten beschouwing (bevestigingsworkflow blijft intact).
  // - Prestaties van personen die intussen uit de planning zijn gehaald blijven behouden.
  // - Sessies met onbekende namen worden overgeslagen (nooit stil uren laten verdwijnen).
  const handleHerbereken=async()=>{
    if(busy)return
    setBusy(true)
    let wrote=false
    try{
      // Verse data ophalen zodat we niet op mogelijk verouderde lokale state rekenen
      const[fi,fe,fs,fa,fc]=await Promise.all([dbGet('sw_inst'),dbGet('sw_ent'),dbGet('sw_sched'),dbGet('sw_att'),dbGet('sw_conf')])
      const cInst=fi?migrateInst(fi):inst
      const cEnt=fe||entries||[]
      const cSchedV=migrateSchedData(fs||sched) // versieplanning; oud arrayformaat wordt automatisch gemigreerd
      const cAtt=fa||att||{}
      const cConf=fc||conf||[]
      const ms2=`${yr}-${String(mo+1).padStart(2,'0')}`
      const lastDay=new Date(yr,mo+1,0).getDate()
      const lastDate=`${ms2}-${String(lastDay).padStart(2,'0')}`
      // Alle maandagen van weken die (deels) in deze maand vallen
      const mondays=[]
      for(let m=getMon(`${ms2}-01`);m<=lastDate;m=addDays(m,7))mondays.push(m)

      const entByRef={}
      cEnt.forEach(e=>{if(e._sessRef){(entByRef[e._sessRef]=entByRef[e._sessRef]||[]).push(e)}})

      const visited=new Set(),newByRef={},warnings=[]
      // Per week de planningsversie gebruiken die in DIE week geldt: prestaties van
      // vóór een planningswijziging worden dus herberekend met de oude planning.
      mondays.forEach(wk=>schedFor(cSchedV,wk).forEach(locObj=>locObj.sessions.forEach(sess=>{
        if(!(sess.dag in DAY_IDX)){
          // Ongeldige dag → datum niet betrouwbaar te berekenen. Bevestigde entries ongewijzigd laten en melden.
          const refX=`${wk}_${locObj.locId}_${sess.id}`
          if((entByRef[refX]||[]).some(e=>e.date&&e.date.startsWith(ms2))||cConf.includes(refX)){
            visited.add(refX)
            warnings.push(`${locObj.name} · sessie '${sess.id}' heeft ongeldige dag ('${sess.dag||'leeg'}') → ongewijzigd gelaten; pas de planning aan`)
          }
          return
        }
        const date=getDayDate(wk,sess.dag)
        if(!date.startsWith(ms2))return // maandgrens: filteren op sessiedatum, niet op week
        const ref=`${wk}_${locObj.locId}_${sess.id}`
        const old=entByRef[ref]||[]
        if(!old.length&&!cConf.includes(ref))return // nooit bevestigd → niet aanraken
        visited.add(ref)
        const gen=[],unknown=[]
        sess.members.forEach(m=>{
          const mk=`${m.name}|${m.role||'lesgever'}`
          const b=cAtt[wk]?.[locObj.locId]?.[sess.id]?.[mk]
          const defH=memberDefH(m,sess.duur).toString()
          const aanwezig=b?b.aanwezig!==false:true
          const sub=(b?.sub||'').trim()
          const hours=b&&b.hours!==undefined?b.hours:defH
          const h=parseFloat(hours||0)
          const lt=m.role&&m.role!=='lesgever'?m.role:sess.type
          if(aanwezig&&h>0&&!isNaN(h)){
            const f=cInst.find(i=>i.name===m.name)
            if(f)gen.push({id:uid(),instId:f.id,date,loc:locObj.name,lt,hours:h,note:'',_sessRef:ref})
            else unknown.push(m.name)
          }else if(!aanwezig&&sub&&h>0&&!isNaN(h)){
            const f=cInst.find(i=>i.name===sub)
            if(f)gen.push({id:uid(),instId:f.id,date,loc:locObj.name,lt,hours:h,note:`Vervanger voor ${m.name}`,_sessRef:ref})
            else unknown.push(`${sub} (vervanger voor ${m.name})`)
          }
        })
        if(unknown.length){
          warnings.push(`${locObj.name} · ${sess.dag} ${fmtShort(date)}: onbekende naam: ${[...new Set(unknown)].join(', ')} → sessie ongewijzigd gelaten`)
          return
        }
        // Personen die niet meer in de planning van deze sessie staan: hun bestaande entries blijven behouden
        const memberNames=new Set(sess.members.map(m=>m.name))
        const orphans=old.filter(e=>{
          const mm=(e.note||'').match(/^Vervanger voor (.+)$/)
          const owner=mm?mm[1]:(cInst.find(i=>i.id===e.instId)?.name||'')
          return !owner||!memberNames.has(owner)
        })
        newByRef[ref]=[...gen,...orphans]
      })))

      // Alleen refs die ECHT veranderd zijn wegschrijven (identieke sessies behouden hun bestaande entries)
      const norm=list=>list.map(e=>`${e.instId}§${e.date}§${e.loc}§${e.lt}§${e.hours}§${e.note||''}`).sort().join('||')
      const changedRefs=Object.keys(newByRef).filter(r=>norm(newByRef[r])!==norm(entByRef[r]||[]))
      // Bevestigde sessies waarvan de sessie/locatie niet meer in de planning staat → ongewijzigd laten, wel melden
      const orphanSess=new Set(cEnt.filter(e=>e._sessRef&&e.date&&e.date.startsWith(ms2)&&!visited.has(e._sessRef)).map(e=>e._sessRef))

      if(!Object.keys(newByRef).length&&!warnings.length){
        alert(`Geen bevestigde sessies gevonden voor ${MNL[mo]} ${yr}.${orphanSess.size?`\n\nℹ ${orphanSess.size} bevestigde sessie(s) staan niet meer in de planning en blijven ongewijzigd.`:''}`)
        return
      }
      if(!changedRefs.length){
        alert(`✓ Alles is al up-to-date voor ${MNL[mo]} ${yr} — geen verschillen gevonden tussen aanwezigheidsdata en maandoverzicht.${warnings.length?`\n\n⚠ ${warnings.join('\n⚠ ')}`:''}${orphanSess.size?`\n\nℹ ${orphanSess.size} bevestigde sessie(s) staan niet meer in de planning en blijven ongewijzigd.`:''}`)
        onLog('herberekening',`Herberekening ${MNL[mo]} ${yr}: geen wijzigingen${warnings.length?` (${warnings.length} waarschuwing(en))`:''}`)
        setHerberekend(true);setTimeout(()=>setHerberekend(false),2500)
        await safeRefresh()
        return
      }

      const chSet=new Set(changedRefs)
      const finalEnt=[...cEnt.filter(e=>!e._sessRef||!chSet.has(e._sessRef)),...changedRefs.flatMap(r=>newByRef[r])]
      let finalConf=cConf.filter(r=>!chSet.has(r)||newByRef[r].length===0)
      changedRefs.forEach(r=>{if(newByRef[r].length===0&&!finalConf.includes(r))finalConf.push(r)})

      // Samenvatting: gewijzigde maandtotalen per persoon (oud → nieuw)
      const totals=list=>{const t={};list.forEach(e=>{if(!e.date||!e.date.startsWith(ms2))return;t[e.instId]=r2((t[e.instId]||0)+amtOf(cInst.find(i=>i.id===e.instId)?.rates?.[e.lt],e.hours))});return t}
      const tb=totals(cEnt),ta=totals(finalEnt)
      const diffs=[...new Set([...Object.keys(tb),...Object.keys(ta)])]
        .map(id=>({name:cInst.find(i=>i.id===id)?.name||'?',b:tb[id]||0,a:ta[id]||0}))
        .filter(d=>Math.abs(d.a-d.b)>=0.005)
        .sort((x,y)=>x.name.localeCompare(y.name))

      const msg=[
        `HERBEREKENING ${MNL[mo].toUpperCase()} ${yr}`,
        ``,
        `• ${changedRefs.length} van ${Object.keys(newByRef).length} bevestigde sessies worden bijgewerkt`,
        `• Manuele invoer (tabblad Uren invoeren) blijft volledig behouden`,
        diffs.length?`\nGewijzigde maandtotalen:\n${diffs.map(d=>`  ${d.name}: ${euro(d.b)} → ${euro(d.a)}`).join('\n')}`:`\nGeen gewijzigde persoonstotalen (wel interne wijzigingen, bv. vervanger of notitie).`,
        warnings.length?`\n⚠ OVERGESLAGEN (onbekende namen — eerst toevoegen via Lesgevers):\n${warnings.map(w=>'  '+w).join('\n')}`:'',
        orphanSess.size?`\nℹ ${orphanSess.size} bevestigde sessie(s) staan niet meer in de planning — blijven ongewijzigd.`:'',
        `\nDoorvoeren?`
      ].filter(Boolean).join('\n')
      if(!window.confirm(msg))return

      _recordSelf('sw_ent',finalEnt)
      _recordSelf('sw_conf',finalConf)
      await dbSet('sw_ent',finalEnt)
      wrote=true
      onApplied({entries:finalEnt})
      await dbSet('sw_conf',finalConf)
      onApplied({conf:finalConf}) // scherm meteen bijwerken, ook als verversen straks mislukt
      onLog('herberekening',`Herberekening ${MNL[mo]} ${yr}: ${changedRefs.length} sessie(s) bijgewerkt${diffs.length?` — totalen gewijzigd voor: ${diffs.map(d=>d.name).join(', ')}`:''}${warnings.length?` (${warnings.length} waarschuwing(en))`:''}`)
      await safeRefresh()
      setHerberekend(true)
      setTimeout(()=>setHerberekend(false),2500)
    }catch(err){
      console.error('Herberekening mislukt:',err)
      alert(failMsg('Herberekening',err,wrote))
    }finally{
      setBusy(false)
    }
  }

  const ms=`${yr}-${String(mo+1).padStart(2,'0')}`
  const me=entries.filter(e=>e.date&&e.date.startsWith(ms))
  const sum=useMemo(()=>{const m={};me.forEach(e=>{if(!m[e.instId]){m[e.instId]={};LT.forEach(t=>{m[e.instId][t]={h:0,a:0}})}const r=parseFloat(inst.find(i=>i.id===e.instId)?.rates?.[e.lt])||0;if(!m[e.instId][e.lt])m[e.instId][e.lt]={h:0,a:0};m[e.instId][e.lt].h+=e.hours;m[e.instId][e.lt].a=r2(m[e.instId][e.lt].a+amtOf(r,e.hours))});return m},[me,inst])
  const rows=st=>inst.filter(i=>i.status===st&&sum[i.id]).sort((a,b)=>a.name.localeCompare(b.name)).map(i=>({i,s:sum[i.id],tot:r2(Object.values(sum[i.id]).reduce((a,t)=>a+(t?.a||0),0))}))
  const pKey=(instId)=>`${yr}_${mo}_${instId}`
  const isPaid=instId=>paid[pKey(instId)]||false
  const togPaid=instId=>{const k=pKey(instId);const wasPaid=paid[k];const i=inst.find(x=>x.id===instId);onLog('betaald',`${i?.name||'?'} ${wasPaid?'niet meer':''}gemarkeerd als betaald voor ${MNL[mo]} ${yr}`);onSavePaid({...paid,[k]:!paid[k]})}

  const exportXL=()=>{onLog('export',`Excel export voor ${MNL[mo]} ${yr}`);const mn=MNL[mo],d=[];d.push([`Uitbetalingen ${mn} ${yr}`],[]);const hdr=['Naam','Statuut','IBAN',...LT.flatMap(t=>[LL[t]+' u',LL[t]+' €']),'TOTAAL €','Betaald'];['zelfstandige','vrijwilliger'].forEach(st=>{d.push([st==='zelfstandige'?'ZELFSTANDIGEN':'VRIJWILLIGERS']);d.push(hdr);const rs=rows(st);if(!rs.length){d.push(['(geen)']);d.push([]);return}const th={},ta={};LT.forEach(t=>{th[t]=0;ta[t]=0});rs.forEach(({i,s,tot})=>{const row=[i.name,i.status,i.iban||''];LT.forEach(t=>{row.push(s[t].h||0);row.push(+(s[t].a||0).toFixed(2));th[t]+=s[t].h||0;ta[t]+=s[t].a||0});row.push(+tot.toFixed(2));row.push(isPaid(i.id)?'Betaald':'Niet betaald');d.push(row)});const tr=['TOTAAL','',''];LT.forEach(t=>{tr.push(th[t]);tr.push(+ta[t].toFixed(2))});tr.push(+LT.reduce((s,t)=>s+ta[t],0).toFixed(2));d.push(tr);d.push([])});const ws=XLSX.utils.aoa_to_sheet(d);ws['!cols']=[{wch:26},{wch:14},{wch:22},...LT.flatMap(()=>[{wch:8},{wch:11}]),{wch:12},{wch:12}];const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,`${mn} ${yr}`);XLSX.writeFile(wb,`Uitbetalingen_${mn}_${yr}.xlsx`)}
  const Sec=({st})=>{const rs=rows(st);const gt=rs.reduce((s,r)=>s+r.tot,0);if(!rs.length)return null;return(<div style={{marginBottom:24}}>
    <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:10}}><SBadge s={st}/><span style={{fontSize:13,color:'#64748b'}}>{rs.length} personen</span><span style={{fontWeight:700,color:'#0d9488'}}>{euro(gt)}</span></div>
    <div style={{overflowX:'auto',borderRadius:10,border:'1px solid #e2e8f0'}}><table style={{width:'100%',borderCollapse:'collapse',fontSize:12}}>
      <thead>
        <tr style={{background:'#0f2133'}}>
          <th style={{...S.th,color:'rgba(255,255,255,0.65)',minWidth:130,padding:'9px 12px'}}>Naam</th>
          {LT.map(t=><th key={t} colSpan={2} style={{...S.th,color:'rgba(255,255,255,0.65)',textAlign:'center',borderLeft:'1px solid rgba(255,255,255,0.1)',padding:'9px 6px',fontSize:10}}>{LL[t]}</th>)}
          <th style={{...S.th,color:'#2dd4bf',textAlign:'right',padding:'9px 12px'}}>Totaal</th>
          <th style={{...S.th,color:'rgba(255,255,255,0.65)',padding:'9px 12px',minWidth:80}}>IBAN</th>
          <th style={{...S.th,color:'rgba(255,255,255,0.65)',textAlign:'center',padding:'9px 10px'}}>Betaald</th>
        </tr>
        <tr style={{background:'#162840'}}><td style={{padding:'2px 12px'}}/>{LT.map(t=>[<td key={t+'u'} style={{padding:'2px 6px',fontSize:9,color:'rgba(255,255,255,0.3)',borderLeft:'1px solid rgba(255,255,255,0.07)'}}>u</td>,<td key={t+'e'} style={{padding:'2px 6px',fontSize:9,color:'rgba(255,255,255,0.3)'}}>€</td>])}<td/><td/><td/></tr>
      </thead>
      <tbody>{rs.map(({i,s,tot},idx)=>{
          const myEntries=me.filter(e=>e.instId===i.id)
          return(<React.Fragment key={i.id}>
          <tr style={{background:idx%2?'#fafcff':'#fff',borderBottom:'1px solid #f1f5f9',cursor:'pointer'}} onClick={()=>setExpanded(prev=>({...prev,[i.id]:!prev[i.id]}))}>
            <td style={{...S.td,fontWeight:600}}>
              <span style={{marginRight:6,fontSize:10,color:'#94a3b8'}}>{expanded[i.id]?'▼':'▶'}</span>
              {i.name}
            </td>
            {LT.map(t=>[<td key={t+'h'} style={{...S.td,color:s[t]?.h?'#334155':'#e2e8f0',borderLeft:'1px solid #f1f5f9',padding:'8px 6px'}}>{s[t]?.h?s[t].h+'u':'—'}</td>,<td key={t+'a'} style={{...S.td,textAlign:'right',whiteSpace:'nowrap',color:s[t]?.a?'#0d9488':'#e2e8f0',fontWeight:s[t]?.a?600:400,padding:'8px 6px'}}>{s[t]?.a?euro(s[t].a):'—'}</td>])}
            <td style={{...S.td,textAlign:'right',whiteSpace:'nowrap',fontWeight:700,background:'#f0fdf9'}}>{euro(tot)}</td>
            <td style={{...S.td,fontFamily:'monospace',fontSize:10,color:'#64748b',whiteSpace:'nowrap'}}>{i.iban||'—'}</td>
            <td style={{...S.td,textAlign:'center'}}>
              <button onClick={e=>{e.stopPropagation();togPaid(i.id)}} title={isPaid(i.id)?'Betaald':'Niet betaald'} style={{background:'none',border:'none',cursor:'pointer',fontSize:20,color:isPaid(i.id)?'#16a34a':'#ef4444',padding:'0 4px'}}>
                {isPaid(i.id)?'✓':'✗'}
              </button>
            </td>
          </tr>
          {expanded[i.id]&&<tr style={{background:'#f8fafc'}}>
            <td colSpan={3+LT.length*2+3} style={{padding:'0 14px 10px 32px'}}>
              <div style={{fontSize:12,color:'#475569',marginTop:6,marginBottom:4,fontWeight:600}}>Individuele invoer ({myEntries.length} regels) — dubbele controle:</div>
              <table style={{width:'100%',borderCollapse:'collapse',fontSize:12}}>
                <thead><tr style={{borderBottom:'1px solid #e2e8f0'}}>{['Datum','Locatie','Lestype','Uren','Tarief','Bedrag','Notitie'].map(h=><th key={h} style={{...S.th,padding:'4px 8px',fontSize:10}}>{h}</th>)}</tr></thead>
                <tbody>{myEntries.sort((a,b)=>a.date.localeCompare(b.date)).map((e,ei)=>{
                  const rate=parseFloat(i.rates?.[e.lt])||0
                  const calcAmt=amtOf(rate,e.hours)
                  const storeAmt=s[e.lt]?.a
                  return(<tr key={e.id} style={{borderBottom:'1px solid #f1f5f9',background:ei%2?'#fff':'#fafbfc'}}>
                    <td style={{padding:'4px 8px',color:'#475569'}}>{e.date}</td>
                    <td style={{padding:'4px 8px',color:'#475569'}}>{e.loc}</td>
                    <td style={{padding:'4px 8px',color:'#475569'}}>{LL[e.lt]||e.lt}</td>
                    <td style={{padding:'4px 8px',fontWeight:600}}>{e.hours}u</td>
                    <td style={{padding:'4px 8px',color:'#64748b'}}>€{rate}/u</td>
                    <td style={{padding:'4px 8px',fontWeight:600,color:'#0d9488'}}>{euro(calcAmt)}</td>
                    <td style={{padding:'4px 8px',color:'#94a3b8',maxWidth:120,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{e.note||'—'}</td>
                  </tr>)
                })}</tbody>
                <tfoot><tr style={{background:'#f0fdf9',borderTop:'2px solid #e2e8f0'}}>
                  <td colSpan={5} style={{padding:'5px 8px',fontWeight:700,fontSize:12,color:'#0f172a'}}>CONTROLE TOTAAL:</td>
                  <td style={{padding:'5px 8px',fontWeight:700,color:'#0d9488'}}>{euro(r2(myEntries.reduce((s,e)=>s+amtOf(i.rates?.[e.lt],e.hours),0)))}</td>
                  <td/>
                </tr></tfoot>
              </table>
            </td>
          </tr>}
          </React.Fragment>)
        })}</tbody>
    </table></div>
  </div>)}
  return(<div>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:16}}>
      <Title t="Maandoverzicht" s="Overzicht per maand — IBAN, betaaldstatus en Excel-export."/>
      <div style={{display:'flex',gap:8,alignItems:'center',flexShrink:0}}>
        <select value={mo} onChange={e=>setMo(+e.target.value)} style={{...S.inp,padding:'6px 10px'}}>{MNL.map((m,i)=><option key={i} value={i}>{m}</option>)}</select>
        <select value={yr} onChange={e=>setYr(+e.target.value)} style={{...S.inp,width:82,padding:'6px 10px'}}>{yearOpts().map(y=><option key={y}>{y}</option>)}</select>
        <button onClick={exportXL} style={{...S.btnP,background:'#0d9488'}}>↓ Excel</button>
          <button onClick={handleDatumcontrole} disabled={busy} title="Controleert of alle sessie-prestaties van deze maand kloppen met de planning van hun week (spoort spookprestaties en verkeerde datums op)." style={{...S.btnP,background:busy?'#94a3b8':'#0891b2',display:'flex',alignItems:'center',gap:6,cursor:busy?'not-allowed':'pointer'}}>🔍 Datumcontrole</button>
          <button onClick={handleHerbereken} disabled={busy} title="Herberekent alle bevestigde sessies van deze maand uit de actuele aanwezigheidsdata. Manuele invoer blijft behouden." style={{...S.btnP,background:busy?'#94a3b8':'#7c3aed',display:'flex',alignItems:'center',gap:6,minWidth:140,cursor:busy?'not-allowed':'pointer'}}>{busy?'⏳ Bezig...':herberekend?'✓ Bijgewerkt!':'🔄 Herbereken'}</button>
      </div>
    </div>
    {me.length===0?<div style={{...S.card,textAlign:'center',padding:'44px 0',color:'#94a3b8'}}><div style={{fontSize:30,marginBottom:8}}>📋</div><p style={{color:'#64748b',fontWeight:600,margin:'0 0 4px'}}>Geen uren voor {MNL[mo]} {yr}</p></div>
    :<div style={S.card}><Sec st="zelfstandige"/><Sec st="vrijwilliger"/></div>}

  </div>)
}

// ─── NOTITIES ─────────────────────────────────────────────────────────────────
function Notities({sched,att,inst,notes,onSaveNotes,onLog}){
  const[subTab,setSubTab]=useState('vervanging')
  const[filterLoc,setFilterLoc]=useState('')
  const[filterInst,setFilterInst]=useState('')
  const[form,setForm]=useState({locId:'',instName:'',text:''})
  const[del,setDel]=useState(null)

  // Vervangingsnotities uit att-data
  const subNotes=useMemo(()=>{
    const r=[]
    Object.keys(att).forEach(wk=>{Object.keys(att[wk]).forEach(locId=>{
      const loc=schedFor(sched,wk).find(l=>l.locId===locId);if(!loc)return
      Object.keys(att[wk][locId]).forEach(sessId=>{
        const sess=loc.sessions.find(s=>s.id===sessId);if(!sess)return
        const date=getDayDate(wk,sess.dag)
        Object.keys(att[wk][locId][sessId]).forEach(mk=>{
          const a=att[wk][locId][sessId][mk]
          const[instName,memberRole]=mk.includes('|')?mk.split('|'):[mk,'lesgever']
          if(a.note){
            r.push({
              id:`att_${wk}_${locId}_${sessId}_${mk}`,
              locId,locName:loc.name,instName,memberRole,
              sub:a.sub,text:a.note,date,dag:sess.dag,type:sess.type,
              fromSub:true
            })
          }
        })
      })
    })})
    return r.sort((a,b)=>b.date.localeCompare(a.date))
  },[att,sched])

  const filterFn=n=>{
    if(filterLoc&&n.locId!==filterLoc)return false
    if(filterInst&&!n.instName.toLowerCase().includes(filterInst.toLowerCase()))return false
    return true
  }
  const filteredSub=subNotes.filter(filterFn)
  const filteredMan=notes.filter(filterFn).sort((a,b)=>b.date.localeCompare(a.date))

  const addNote=()=>{
    if(!form.text.trim())return
    const locName=latestLocs(sched).find(l=>l.locId===form.locId)?.name||'Algemeen'
    onLog('notitie_toegevoegd',`Manuele notitie toegevoegd${form.instName?' voor '+form.instName:''} @ ${locName||'Algemeen'}`)
    onSaveNotes([...notes,{id:uid(),locId:form.locId,locName,instName:form.instName,text:form.text.trim(),date:todayBE(),fromSub:false}])
    setForm({locId:'',instName:'',text:''})
  }

  return(<div>
    <Title t="Notities" s="Vervangingsnotities uit Overzicht lessen en manuele notities per lesgever."/>

    {/* Sub-tabs */}
    <div style={{display:'flex',gap:0,marginBottom:16,background:'#fff',borderRadius:10,border:'1px solid #e2e8f0',overflow:'hidden',width:'fit-content'}}>
      {[
        {k:'vervanging',l:`Vervangingsnotities`,cnt:subNotes.length},
        {k:'manueel',l:'Manuele notities',cnt:notes.length}
      ].map(t=>(
        <button key={t.k} onClick={()=>setSubTab(t.k)} style={{padding:'9px 20px',border:'none',cursor:'pointer',fontSize:13,fontWeight:600,fontFamily:'inherit',background:subTab===t.k?'#0f2133':'transparent',color:subTab===t.k?'#2dd4bf':'#64748b',display:'flex',alignItems:'center',gap:7,transition:'all 0.15s'}}>
          {t.l}
          <span style={{padding:'1px 7px',borderRadius:20,fontSize:11,fontWeight:700,background:subTab===t.k?'rgba(45,212,191,0.2)':'#f1f5f9',color:subTab===t.k?'#2dd4bf':'#94a3b8'}}>{t.cnt}</span>
        </button>
      ))}
    </div>

    {/* Filter balk */}
    <div style={{display:'flex',gap:10,marginBottom:14,flexWrap:'wrap',alignItems:'center'}}>
      <select value={filterLoc} onChange={e=>setFilterLoc(e.target.value)} style={{...S.inp,width:'auto',padding:'6px 10px'}}>
        <option value="">Alle locaties</option>{latestLocs(sched).map(l=><option key={l.locId} value={l.locId}>{l.name}</option>)}
      </select>
      <input value={filterInst} onChange={e=>setFilterInst(e.target.value)} placeholder="Filter op lesgever..." style={{...S.inp,width:200}}/>
      {(filterLoc||filterInst)&&<button onClick={()=>{setFilterLoc('');setFilterInst('')}} style={S.btnSm}>✕ Reset</button>}
    </div>

    {/* ── Vervangingsnotities ── */}
    {subTab==='vervanging'&&(
      <div style={S.card}>
        <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}>
          <div style={{width:4,height:18,background:'#f59e0b',borderRadius:2}}/>
          <h3 style={{fontSize:14,fontWeight:700,margin:0}}>Notities uit Overzicht lessen</h3>
          <span style={{fontSize:12,color:'#64748b'}}>{filteredSub.length} notities</span>
        </div>
        {filteredSub.length===0
          ?<p style={{color:'#94a3b8',fontSize:13,textAlign:'center',padding:'20px 0'}}>
              {subNotes.length===0?'Nog geen vervangingsnotities. Voeg een notitie toe bij een afwezigheid in Overzicht lessen.':'Geen notities voor de geselecteerde filters.'}
            </p>
          :<div style={{display:'flex',flexDirection:'column',gap:8}}>
            {filteredSub.map(n=>(
              <div key={n.id} style={{borderRadius:10,border:'1px solid #fef3c7',padding:'12px 16px',background:'#fffbeb',borderLeft:'3px solid #f59e0b'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:6,flexWrap:'wrap',gap:6}}>
                  <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
                    <span style={{padding:'1px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:'#fef3c7',color:'#92400e'}}>Vervanging</span>
                    <span style={{fontSize:13,fontWeight:700,color:'#0f172a'}}>{n.instName}</span>
                    {n.memberRole&&n.memberRole!=='lesgever'&&<span style={{fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[n.memberRole]?.[0]||'#f1f5f9',color:RC[n.memberRole]?.[1]||'#475569',fontWeight:600}}>{n.memberRole}</span>}
                    <span style={{fontSize:12,color:'#64748b'}}>· {n.locName}</span>
                    <TypeBadge type={n.type}/>
                    {n.sub&&<span style={{fontSize:12,color:'#475569'}}>→ vervanger: <b>{n.sub}</b></span>}
                  </div>
                  <span style={{fontSize:11,color:'#94a3b8',whiteSpace:'nowrap'}}>{fmtDate(n.date)} ({n.dag})</span>
                </div>
                <p style={{margin:0,fontSize:13,color:'#334155',lineHeight:1.5}}>{n.text}</p>
              </div>
            ))}
          </div>
        }
      </div>
    )}

    {/* ── Manuele notities ── */}
    {subTab==='manueel'&&(<>
      <div style={S.card}>
        <h3 style={{fontSize:14,fontWeight:600,margin:'0 0 12px',color:'#0f172a'}}>Nieuwe notitie toevoegen</h3>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginBottom:10}}>
          <div><label style={S.lbl}>Locatie</label>
            <select value={form.locId} onChange={e=>setForm(p=>({...p,locId:e.target.value}))} style={{...ii,padding:'8px 10px'}}>
              <option value="">Geen / Algemeen</option>{latestLocs(sched).map(l=><option key={l.locId} value={l.locId}>{l.name}</option>)}
            </select>
          </div>
          <div><label style={S.lbl}>Lesgever (optioneel)</label>
            <input list="ilist-n" value={form.instName} onChange={e=>setForm(p=>({...p,instName:e.target.value}))} placeholder="Naam lesgever..." style={{...ii,padding:'8px 10px'}}/>
            <datalist id="ilist-n">{inst.map(i=><option key={i.id} value={i.name}/>)}</datalist>
          </div>
        </div>
        <div style={{display:'flex',gap:10}}>
          <textarea value={form.text} onChange={e=>setForm(p=>({...p,text:e.target.value}))} placeholder="Notitie..." rows={2} style={{...ii,flex:1,resize:'vertical',padding:'8px 10px'}}/>
          <button onClick={addNote} style={{...S.btnP,alignSelf:'flex-end',whiteSpace:'nowrap'}}>+ Toevoegen</button>
        </div>
      </div>
      <div style={S.card}>
        <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}>
          <div style={{width:4,height:18,background:'#2dd4bf',borderRadius:2}}/>
          <h3 style={{fontSize:14,fontWeight:700,margin:0}}>Manuele notities</h3>
          <span style={{fontSize:12,color:'#64748b'}}>{filteredMan.length} notities</span>
        </div>
        {filteredMan.length===0
          ?<p style={{color:'#94a3b8',fontSize:13,textAlign:'center',padding:'20px 0'}}>Geen manuele notities gevonden.</p>
          :<div style={{display:'flex',flexDirection:'column',gap:8}}>
            {filteredMan.map((n,i)=>(
              <div key={n.id} style={{borderRadius:10,border:'1px solid #e2e8f0',padding:'12px 16px',background:'#fff',borderLeft:'3px solid #2dd4bf'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:6}}>
                  <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
                    <span style={{fontSize:13,fontWeight:700,color:'#0f172a'}}>{n.instName||'Algemeen'}</span>
                    {n.locName&&n.locName!=='Algemeen'&&<span style={{fontSize:12,color:'#64748b'}}>· {n.locName}</span>}
                    <span style={{fontSize:11,color:'#94a3b8'}}>{fmtDate(n.date)}</span>
                  </div>
                  {del===n.id
                    ?<span style={{display:'flex',gap:4}}>
                        <button onClick={()=>{onLog('notitie_verwijderd',`Manuele notitie verwijderd${n.instName?' voor '+n.instName:''} @ ${n.locName||'Algemeen'}`);onSaveNotes(notes.filter(x=>x.id!==n.id));setDel(null)}} style={{...S.btnSm,background:'#fee2e2',color:'#dc2626'}}>Ja</button>
                        <button onClick={()=>setDel(null)} style={S.btnSm}>Nee</button>
                      </span>
                    :<button onClick={()=>setDel(n.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#cbd5e1',fontSize:16,padding:'0 4px'}}>×</button>
                  }
                </div>
                <p style={{margin:0,fontSize:13,color:'#334155',lineHeight:1.5}}>{n.text}</p>
              </div>
            ))}
          </div>
        }
      </div>
    </>)}
  </div>)
}

// ─── LESGEVERS ────────────────────────────────────────────────────────────────
function Lesgevers({inst,onSave,onLog}){
  const[modal,setModal]=useState(false);const[eid,setEid]=useState(null);const[search,setSearch]=useState('');const[fst,setFst]=useState('all');const[f,setF]=useState(null);const[del,setDel]=useState(null)
  const empty={name:'',status:'vrijwilliger',email:'',iban:'',rates:{kids:30,volwassenen:30,coordinator:0,redder:20,onthaalmedewerker:0,toezichter:14,hulp_coordinator_np:0,hulp_coordinator_p:12.5}}
  const openAdd=()=>{setF({...empty,rates:{...empty.rates}});setEid(null);setModal(true)}
  const openEdit=i=>{setF({...i,rates:{...i.rates}});setEid(i.id);setModal(true)}
  const save=()=>{if(!f.name.trim())return;onLog(eid?'lesgever_bewerkt':'lesgever_toegevoegd',`${eid?'Lesgever bewerkt':'Lesgever toegevoegd'}: ${f.name} (${f.status})`);onSave(eid?inst.map(i=>i.id===eid?{...f,id:eid}:i):[...inst,{...f,id:uid()}]);setModal(false)}
  const list=inst.filter(i=>fst==='all'||i.status===fst).filter(i=>i.name.toLowerCase().includes(search.toLowerCase())||i.email?.toLowerCase().includes(search.toLowerCase())).sort((a,b)=>a.status!==b.status?(a.status==='zelfstandige'?-1:1):a.name.localeCompare(b.name))

  return(<div>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:16}}>
      <Title t="Lesgevers" s={`${inst.length} lesgevers — tarieven, IBAN en e-mailadres`}/>
      <button onClick={openAdd} style={S.btnP}>+ Nieuwe lesgever</button>
    </div>
    <div style={{display:'flex',gap:10,marginBottom:12}}>
      <input placeholder="Zoeken op naam of e-mail..." value={search} onChange={e=>setSearch(e.target.value)} style={{...ii,width:240}}/>
      <select value={fst} onChange={e=>setFst(e.target.value)} style={{...ii,width:'auto',padding:'8px 12px'}}><option value="all">Alle</option><option value="zelfstandige">Zelfstandigen</option><option value="vrijwilliger">Vrijwilligers</option></select>
    </div>
    <div style={{...S.card,padding:0,overflow:'hidden'}}><div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
      <thead><tr style={{background:'#f8fafc',borderBottom:'1px solid #e2e8f0'}}>{['Naam','Statuut','Kids','Volwas','Coord','Redder','Onthaal','Toez.','H.C.NB','H.C.B','IBAN','E-mail',''].map(h=><th key={h} style={h===''?{...S.th,...STK}:S.th}>{h}</th>)}</tr></thead>
      <tbody>{list.map((i,idx)=>(<tr key={i.id} style={{borderBottom:'1px solid #f8fafc',background:idx%2?'#fafcff':'#fff'}}>
        <td style={{...S.td,fontWeight:600}}>{i.name}</td><td style={S.td}><SBadge s={i.status}/></td>
        {['kids','volwassenen','coordinator','redder','onthaalmedewerker','toezichter','hulp_coordinator_np','hulp_coordinator_p'].map(t=><td key={t} style={{...S.td,color:i.rates[t]?'#475569':'#e2e8f0',padding:'8px 10px'}}>{i.rates[t]?'€'+i.rates[t]:'—'}</td>)}
        <td style={{...S.td,fontFamily:'monospace',fontSize:10,color:'#64748b',whiteSpace:'nowrap'}}>{i.iban||'—'}</td>
        <td style={{...S.td,fontSize:12,color:'#64748b'}}>{i.email||'—'}</td>
        <td style={{...S.td,whiteSpace:'nowrap',...STK}}><button onClick={()=>openEdit(i)} style={{...S.btnSm,marginRight:5}}>✏</button>
          {del===i.id?<span style={{display:'inline-flex',gap:4}}><button onClick={()=>{onLog('lesgever_verwijderd',`Lesgever verwijderd: ${i.name}`);onSave(inst.filter(x=>x.id!==i.id));setDel(null)}} style={{...S.btnSm,background:'#fee2e2',color:'#dc2626'}}>Ja</button><button onClick={()=>setDel(null)} style={S.btnSm}>Nee</button></span>:<button onClick={()=>setDel(i.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#cbd5e1',fontSize:17,padding:'0 4px'}}>×</button>}
        </td>
      </tr>))}</tbody>
    </table></div>{list.length===0&&<p style={{textAlign:'center',padding:24,color:'#94a3b8',fontSize:13}}>Geen resultaten.</p>}</div>
    {modal&&f&&<div style={{position:'fixed',inset:0,background:'rgba(10,20,35,0.7)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:999,padding:20}}>
      <div style={{background:'#fff',borderRadius:14,padding:24,width:'100%',maxWidth:520,maxHeight:'88vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,0.25)'}}>
        <h3 style={{fontSize:16,fontWeight:700,margin:'0 0 14px'}}>{eid?'Bewerken':'Nieuwe lesgever'}</h3>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:12,marginBottom:14}}>
          <div style={{gridColumn:'span 2'}}><label style={S.lbl}>Naam</label><input value={f.name} onChange={e=>setF(p=>({...p,name:e.target.value}))} style={ii} placeholder="Volledige naam"/></div>
          <div><label style={S.lbl}>Statuut</label><select value={f.status} onChange={e=>setF(p=>({...p,status:e.target.value}))} style={ii}><option value="vrijwilliger">Vrijwilliger</option><option value="zelfstandige">Zelfstandige</option></select></div>
          <div><label style={S.lbl}>IBAN</label><input value={f.iban||''} onChange={e=>setF(p=>({...p,iban:e.target.value}))} style={ii} placeholder="BE00 0000 0000 0000"/></div>
          <div style={{gridColumn:'span 2'}}><label style={S.lbl}>E-mailadres</label><input type="email" value={f.email||''} onChange={e=>setF(p=>({...p,email:e.target.value}))} style={ii} placeholder="naam@email.com"/></div>
        </div>
        <p style={{...S.lbl,marginBottom:8}}>Tarieven (€/uur)</p>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:10,marginBottom:12}}>
          {LT.map(t=><div key={t}><label style={{...S.lbl,fontSize:9}}>{LL[t]}</label><input type="number" step="0.5" min="0" value={f.rates[t]||0} onWheel={e=>e.target.blur()} onChange={e=>setF(p=>({...p,rates:{...p.rates,[t]:parseFloat(e.target.value)||0}}))} style={ii}/></div>)}
        </div>
        <div style={{background:'#f8fafc',borderRadius:8,padding:'7px 12px',marginBottom:12,fontSize:12,color:'#64748b'}}>Standaard: Toezichter €14/u · Redder €20/u · Hulp coörd. betalend: €10 (ZST) / €12,50 (VW)</div>
        <div style={{display:'flex',gap:10,justifyContent:'flex-end'}}><button onClick={()=>setModal(false)} style={S.btnS}>Annuleren</button><button onClick={save} style={S.btnP}>Opslaan</button></div>
      </div>
    </div>}
  </div>)
}

// ─── LOGBOEK ─────────────────────────────────────────────────────────────────
function Logboek({log,username,onChangeUser}){
  const[filterUser,setFilterUser]=useState('')
  const[filterAction,setFilterAction]=useState('')
  const[filterDate,setFilterDate]=useState('')

  const users=[...new Set(log.map(e=>e.user))].sort()
  const filtered=log.filter(e=>{
    if(filterUser&&e.user!==filterUser)return false
    if(filterAction&&e.action!==filterAction)return false
    if(filterDate&&dateBE(e.timestamp)!==filterDate)return false
    return true
  })

  const fmt=ts=>{
    const d=new Date(ts)
    return fmtDateTimeBE(d)
  }

  return(<div>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:16,flexWrap:'wrap',gap:10}}>
      <div>
        <Title t="Logboek" s="Overzicht van alle acties in de app."/>
        <div style={{display:'flex',alignItems:'center',gap:8,marginTop:-8}}>
          <span style={{fontSize:13,color:'#64748b'}}>Ingelogd als:</span>
          <span style={{fontWeight:700,color:'#0f172a',fontSize:13}}>{username}</span>
          <button onClick={onChangeUser} style={{...S.btnSm,fontSize:11,padding:'3px 8px'}}>Wijzigen</button>
        </div>
      </div>
      <div style={{fontSize:13,color:'#64748b',background:'#f8fafc',padding:'6px 12px',borderRadius:8}}>
        {filtered.length} van {log.length} acties
      </div>
    </div>

    {/* Filters */}
    <div style={{display:'flex',gap:10,marginBottom:14,flexWrap:'wrap',alignItems:'center'}}>
      <select value={filterUser} onChange={e=>setFilterUser(e.target.value)} style={{...S.inp,width:'auto',padding:'6px 10px'}}>
        <option value="">Alle gebruikers</option>{users.map(u=><option key={u}>{u}</option>)}
      </select>
      <select value={filterAction} onChange={e=>setFilterAction(e.target.value)} style={{...S.inp,width:'auto',padding:'6px 10px'}}>
        <option value="">Alle acties</option>
        {Object.entries(AC).map(([k,v])=><option key={k} value={k}>{v.l}</option>)}
      </select>
      <input type="date" value={filterDate} onChange={e=>setFilterDate(e.target.value)} style={{...S.inp,padding:'6px 10px'}}/>
      {(filterUser||filterAction||filterDate)&&<button onClick={()=>{setFilterUser('');setFilterAction('');setFilterDate('')}} style={S.btnSm}>✕ Reset</button>}
    </div>

    {log.length===0
      ?<div style={{...S.card,textAlign:'center',padding:'40px 0'}}>
          <div style={{fontSize:28,marginBottom:8}}>📋</div>
          <p style={{color:'#64748b',fontWeight:600,margin:0}}>Nog geen acties geregistreerd.</p>
          <p style={{color:'#94a3b8',fontSize:13,marginTop:4}}>Acties worden automatisch bijgehouden zodra je de app gebruikt.</p>
        </div>
      :<div style={{...S.card,padding:0,overflow:'hidden'}}>
        <div style={{overflowX:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
            <thead>
              <tr style={{background:'#0f2133'}}>
                {['Tijdstip','Gebruiker','Actie','Beschrijving'].map(h=>(
                  <th key={h} style={{...S.th,color:'rgba(255,255,255,0.65)',padding:'10px 14px'}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.length===0
                ?<tr><td colSpan={4} style={{...S.td,textAlign:'center',color:'#94a3b8',padding:'24px'}}>Geen acties voor de geselecteerde filters.</td></tr>
                :filtered.map((e,i)=>{
                  const cfg=AC[e.action]||{l:e.action,c:'#475569',bg:'#f1f5f9'}
                  return(
                    <tr key={e.id} style={{borderBottom:'1px solid #f1f5f9',background:i%2?'#fafcff':'#fff'}}>
                      <td style={{...S.td,whiteSpace:'nowrap',color:'#64748b',fontSize:12}}>{fmt(e.timestamp)}</td>
                      <td style={{...S.td,fontWeight:600}}>
                        <span style={{padding:'3px 9px',borderRadius:20,fontSize:12,background:'#f1f5f9',color:'#334155',fontWeight:600}}>{e.user}</span>
                      </td>
                      <td style={{...S.td,whiteSpace:'nowrap'}}>
                        <span style={{padding:'3px 9px',borderRadius:20,fontSize:12,fontWeight:600,background:cfg.bg,color:cfg.c}}>{cfg.l}</span>
                      </td>
                      <td style={{...S.td,color:'#334155'}}>{e.description}</td>
                    </tr>
                  )
                })
              }
            </tbody>
          </table>
        </div>
      </div>
    }
  </div>)
}
