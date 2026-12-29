import React,{ useState, useEffect, useMemo } from 'react'
import * as XLSX from 'xlsx'
import { dbGet, dbSet, dbGetRow, dbSetIf, supabase } from './supabase.js'

const LT=['kids','volwassenen','coordinator','redder','onthaalmedewerker','toezichter','hulp_coordinator_np','hulp_coordinator_p']
const LL={kids:'Kids',volwassenen:'Volwassenen',coordinator:'Coördinator',redder:'Redder',onthaalmedewerker:'Onthaalmedewerker',toezichter:'Toezichter',hulp_coordinator_np:'Hulp Coörd. (niet bet.)',hulp_coordinator_p:'Hulp Coörd. (betalend)'}
const MNL=['Januari','Februari','Maart','April','Mei','Juni','Juli','Augustus','September','Oktober','November','December']
const ROLES=['lesgever','coordinator','redder','onthaalmedewerker','toezichter','hulp_coordinator_np','hulp_coordinator_p']
const RC={lesgever:['#edf1fd','#2b49a6'],coordinator:['#edf1fd','#363029'],redder:['#fee2e2','#991b1b'],onthaalmedewerker:['#fff3e1','#975b00'],toezichter:['#edf1fd','#2b49a6'],hulp_coordinator_np:['#edf1fd','#363029'],hulp_coordinator_p:['#fff3e1','#975b00']}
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

// Huisstijl Impact Zwemschool (design system "Impact Antwerp", tak Zwemschool).
const C={deep:'#2b49a6',blue:'#809cf0',purple:'#b0a1e0',tint:'#edf1fd',aqua:'#b5f0f0',ink:'#363029',soft:'#6b6359',line:'#e6e1d6',white:'#ffffff'}
const FONT='"Poppins","Helvetica Neue",Arial,sans-serif'
// Indeling van de app: smal menu links (pictogram met woord), inhoud rechts op een lichtblauwe ondergrond.
// Op een smal scherm (telefoon) wordt het menu een balk bovenaan.
const APP_CSS=`
.app-schil{display:flex;align-items:flex-start}
.app-kop{flex:0 0 104px;width:104px;height:100vh;position:sticky;top:0;box-sizing:border-box;overflow-y:auto;display:flex;flex-direction:column;align-items:center;gap:10px;padding:18px 0 14px}
.app-logo{width:84px;height:auto;margin-bottom:6px}
.app-kop nav{display:flex;flex-direction:column;align-items:center;gap:10px}
.app-tab{display:flex;flex-direction:column;align-items:center;gap:3px;width:96px;padding:0;border:none;background:transparent;color:#ffffff;font-family:inherit;font-size:11.5px;font-weight:400;cursor:pointer}
.app-ico{width:42px;height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center}
.app-tab:hover .app-ico{box-shadow:inset 0 0 0 1.5px #ffffff}
.app-tab[aria-current=page]{font-weight:600}
.app-tab[aria-current=page] .app-ico{background:#ffffff;color:#2b49a6}
.app-kop button:focus-visible{outline-color:#ffffff}
.app-rest{flex:1}
.app-status{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:11.5px;line-height:1.35;text-align:center;padding:0 6px;color:#ffffff}
.app-naam{padding:5px 12px;border-radius:999px;border:1.5px solid #ffffff;font-size:12.5px;font-weight:600;max-width:84px;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.app-inhoud{flex:1;min-width:0;min-height:100vh}
@media (max-width:760px){
.app-schil{display:block}
.app-kop{position:static;width:auto;height:auto;overflow:visible;flex-direction:row;flex-wrap:wrap;gap:6px 12px;padding:8px 12px}
.app-logo{width:auto;height:30px;margin:0}
.app-kop nav{flex-direction:row;flex-wrap:wrap;gap:2px;flex:1 1 300px}
.app-tab{flex-direction:row;width:auto;padding:7px 12px;border-radius:999px;font-size:13px}
.app-ico{display:none}
.app-tab[aria-current=page]{background:#ffffff;color:#2b49a6}
.app-rest{display:none}
.app-status{flex-direction:row;font-size:12.5px;padding:0}
.app-naam{max-width:none}
.app-scrim{align-items:flex-end!important;padding:0!important}
.app-venster{width:100%!important;border-radius:28px 28px 0 0!important;padding:22px 18px 20px!important}
.app-venster-knoppen{flex-direction:column-reverse!important}
.app-venster-knoppen button{width:100%}
.app-inhoud{min-height:0}
}`
const NAV_ICO={
  dashboard:<><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></>,
  overzicht:<><rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M4 10.5h16M8.5 3.5v4M15.5 3.5v4"/></>,
  uren:<><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></>,
  maand:<path d="M5 19.5V11M12 19.5V5M19 19.5v-6"/>,
  notities:<><path d="M6 4h12a1.5 1.5 0 0 1 1.5 1.5v9L14 20H6a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 6 4z"/><path d="M14 20v-5.5h5.5"/></>,
  lsg:<><circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/></>,
  logboek:<><path d="M9 7h11M9 12h11M9 17h11"/><path d="M4.5 7h.01M4.5 12h.01M4.5 17h.01"/></>,
}
const NavIco=({k})=><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{NAV_ICO[k]}</svg>
// Kleurpunt per lestype: paars = Start to swim (volwassenen), blauw = kids; andere rollen neutraal. Altijd met het woord erbij.
const typeDot=t=>t==='volwassenen'?C.purple:t==='kids'?C.blue:C.soft
const typeName=t=>t==='volwassenen'?'Start to swim':(LL[t]||t)
const Dot=({type,size=11})=><span aria-hidden="true" style={{display:'inline-block',flex:'0 0 auto',width:size,height:size,borderRadius:999,background:typeDot(type)}}/>
const IcoCheck=({size=13,color=C.ink})=><svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
const IcoChev=({dir='right',size=14,color=C.deep})=><svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d={dir==='left'?'M15 5l-7 7 7 7':dir==='down'?'M5 9l7 7 7-7':'M9 5l7 7-7 7'}/></svg>
const PillOk=({children})=><span style={{display:'inline-flex',alignItems:'center',gap:5,padding:'3px 10px',borderRadius:999,background:C.aqua,color:C.ink,fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}><IcoCheck size={12}/>{children}</span>
const PillTodo=({children})=><span style={{display:'inline-block',padding:'3px 10px',borderRadius:999,background:C.ink,color:C.white,fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}>{children}</span>

// Keuzes (week, locatie, maand) blijven bewaard bij het wisselen van tabblad en na herladen,
// maar alleen dezelfde Belgische dag: de volgende dag start je weer op vandaag.
const _sticky={}
const _stickyKey=k=>'sw_ui_'+k
function stickyPut(key,v){const s={d:todayBE(),v};_sticky[key]=s;try{sessionStorage.setItem(_stickyKey(key),JSON.stringify(s))}catch{}}
function stickyGet(key,valid){let s=_sticky[key];if(!s){try{s=JSON.parse(sessionStorage.getItem(_stickyKey(key))||'null')}catch{s=null}}return s&&s.d===todayBE()&&(!valid||valid(s.v))?s.v:undefined}
function _stickyClear(){Object.keys(_sticky).forEach(k=>delete _sticky[k]);try{Object.keys(sessionStorage).filter(k=>k.startsWith('sw_ui_')).forEach(k=>sessionStorage.removeItem(k))}catch{};try{localStorage.removeItem(KLAAR_KEY)}catch{}}
// Afgewerkte weken die iemand op het Dashboard heeft weggeklikt ("Klaar"). Alleen in deze browser
// onthouden (lijst van maandagen); gaat nooit naar de database en verandert niets aan de gegevens.
const KLAAR_KEY='sw_ui_klaar'
function klaarGet(){try{const v=JSON.parse(localStorage.getItem(KLAAR_KEY)||'[]');return Array.isArray(v)?v.filter(x=>typeof x==='string'):[]}catch{return[]}}
function klaarPut(a){try{localStorage.setItem(KLAAR_KEY,JSON.stringify(a))}catch{}}
function useSticky(key,init,valid){
  const[v,setV]=useState(()=>{const s=stickyGet(key,valid);return s!==undefined?s:(typeof init==='function'?init():init)})
  const set=nv=>{setV(nv);stickyPut(key,nv)}
  return[v,set]
}

// Opvolging: welke lessen van een week zijn bevestigd? Alleen lezen, verandert niets.
// Bevestigd = er zijn prestaties met die sessie-ref, of de les staat in sw_conf (afgelast).
// Een les in "wijzigen" telt als open. Een les op een vakantiedag telt alleen mee als ze toch bevestigd is.
const refSetOf=entries=>{const s=new Set();(entries||[]).forEach(e=>{if(e._sessRef)s.add(e._sessRef)});return s}
function weekTodo(sched,week,refs,conf,unlocked,holidays){
  const out=[]
  schedFor(sched,week).forEach(l=>(l.sessions||[]).forEach(s=>{
    if(!(s.dag in DAY_IDX)||!s.members||!s.members.length)return
    const ref=`${week}_${l.locId}_${s.id}`,date=getDayDate(week,s.dag)
    const done=(refs.has(ref)||(conf||[]).includes(ref))&&!(unlocked||[]).includes(ref)
    const vac=vacationOn(holidays,date)
    if(vac&&!done)return
    out.push({ref,date,done,locId:l.locId,locName:l.name,dag:s.dag,type:s.type,sessId:s.id})
  }))
  return out
}

// Laatste kolom met knoppen blijft rechts staan wanneer een tabel horizontaal schuift.
const STK={position:'sticky',right:0,background:'inherit',boxShadow:'-8px 0 8px -8px rgba(15,33,51,0.25)'}
const S={
  inp:{padding:'7px 10px',border:`1.5px solid ${C.ink}`,borderRadius:8,fontSize:13,fontFamily:'inherit',background:C.white,color:C.ink},
  td:{padding:'8px 14px',color:C.ink,verticalAlign:'middle'},
  th:{padding:'9px 14px',textAlign:'left',fontWeight:600,fontSize:12.5,color:C.white,background:C.deep},
  card:{background:C.white,borderRadius:16,padding:20,marginBottom:16},
  btnP:{background:C.deep,color:C.white,border:'none',borderRadius:12,padding:'8px 16px',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'},
  btnS:{background:C.white,color:C.deep,border:`1.5px solid ${C.deep}`,borderRadius:12,padding:'7px 16px',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'},
  btnSm:{background:C.white,color:C.deep,border:`1.5px solid ${C.deep}`,borderRadius:10,padding:'4px 9px',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'},
  btnSmK:{border:'none',borderRadius:10,padding:'5px 10px',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}, // gekleurde variant: krijgt zelf een achtergrond en tekstkleur
  lbl:{display:'block',fontSize:12.5,fontWeight:600,color:C.ink,marginBottom:4},
}

const AC={
  sessie_bevestigd:{l:'Sessie bevestigd',c:'#2b49a6',bg:'#b5f0f0'},
  sessie_gewijzigd:{l:'Sessie gewijzigd',c:'#975b00',bg:'#fff3e1'},
  sessie_verwijderd:{l:'Sessie verwijderd',c:'#dc2626',bg:'#fee2e2'},
  sessie_planning:{l:'Planning gewijzigd',c:'#363029',bg:'#edf1fd'},
  afwezig:{l:'Afwezig gemarkeerd',c:'#dc2626',bg:'#fee2e2'},
  aanwezig:{l:'Aanwezig gemarkeerd',c:'#2b49a6',bg:'#b5f0f0'},
  vervanger_ingevuld:{l:'Vervanger ingevuld',c:'#2b49a6',bg:'#edf1fd'},
  vervanger_dashboard:{l:'Vervanger via dashboard',c:'#2b49a6',bg:'#edf1fd'},
  uren_aangepast:{l:'Uren aangepast',c:'#975b00',bg:'#fff3e1'},
  notitie_vervanging:{l:'Notitie vervanging',c:'#363029',bg:'#edf1fd'},
  comm_status:{l:'Comm. status gewijzigd',c:'#2b49a6',bg:'#edf1fd'},
  comm_bevestigd:{l:'Communicatie ✓',c:'#2b49a6',bg:'#edf1fd'},
  comm_heropend:{l:'Vervanging heropend',c:'#975b00',bg:'#fff3e1'},
  lesgever_bewerkt:{l:'Lesgever bewerkt',c:'#2b49a6',bg:'#edf1fd'},
  lesgever_toegevoegd:{l:'Lesgever toegevoegd',c:'#2b49a6',bg:'#edf1fd'},
  lesgever_verwijderd:{l:'Lesgever verwijderd',c:'#dc2626',bg:'#fee2e2'},
  uren_toegevoegd:{l:'Uren toegevoegd',c:'#2b49a6',bg:'#edf1fd'},
  uren_verwijderd:{l:'Uren verwijderd',c:'#dc2626',bg:'#fee2e2'},
  notitie_toegevoegd:{l:'Notitie toegevoegd',c:'#363029',bg:'#edf1fd'},
  notitie_verwijderd:{l:'Notitie verwijderd',c:'#dc2626',bg:'#fee2e2'},
  betaald:{l:'Betaald gemarkeerd',c:'#2b49a6',bg:'#b5f0f0'},
  export:{l:'Excel export',c:'#363029',bg:'#edf1fd'},
  herberekening:{l:'Herberekening',c:'#2b49a6',bg:'#edf1fd'},
  sessie_ontgrendeld:{l:'Sessie ontgrendeld',c:'#975b00',bg:'#fff3e1'},
  datumcontrole:{l:'Datumcontrole',c:'#2b49a6',bg:'#edf1fd'},
  locatie_toegevoegd:{l:'Locatie toegevoegd',c:'#2b49a6',bg:'#edf1fd'},
  locatie_hernoemd:{l:'Locatie hernoemd',c:'#2b49a6',bg:'#edf1fd'},
  vakanties_gewijzigd:{l:'Vakanties gewijzigd',c:'#2b49a6',bg:'#edf1fd'},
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
// ── Controle vóór bewaren ────────────────────────────────────────────────────
// Vroeger stuurde elke bewaaractie de volledige lijst vanuit het eigen scherm: een tabblad
// dat een nacht openstond, wiste zo bij de eerste klik het werk van een collega.
// Nu: (1) schrijven lukt alleen als de database nog de versie heeft die wij kennen;
// (2) is er intussen iets gewijzigd, dan halen we de nieuwste versie op en passen we
// daarop ALLEEN onze eigen wijziging toe (verschil tussen wat we zagen en wat we ervan maakten).
const _jeq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const _isObj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const _listKey=lists=>{for(const f of ['id','locId','from']){if(lists.every(a=>a.every(x=>_isObj(x)&&typeof x[f]==='string'&&x[f]!=='')&&new Set(a.map(x=>x[f])).size===a.length))return f}return null}
// base = wat wij zagen · ours = wat wij ervan maakten · theirs = wat nu in de database staat
function merge3(base,ours,theirs){
  if(_jeq(ours,theirs))return ours
  if(base===undefined)base=Array.isArray(ours)?[]:_isObj(ours)?{}:undefined
  if(_jeq(ours,base))return theirs   // wij veranderden hier niets → versie van de collega
  if(_jeq(theirs,base))return ours   // de collega veranderde hier niets → onze versie
  if(_isObj(ours)&&_isObj(theirs)){
    const b=_isObj(base)?base:{},out={}
    for(const k of Object.keys(theirs)){
      if(k in ours)out[k]=merge3(b[k],ours[k],theirs[k])
      else if(!(k in b))out[k]=theirs[k]                 // nieuw bij de collega
      else if(!_jeq(theirs[k],b[k]))out[k]=theirs[k]     // wij verwijderden, de collega wijzigde → behouden
    }
    for(const k of Object.keys(ours)){
      if(k in theirs)continue
      if(!(k in b))out[k]=ours[k]                        // nieuw bij ons
      else if(!_jeq(ours[k],b[k]))out[k]=ours[k]         // de collega verwijderde, wij wijzigden → behouden
    }
    return out
  }
  if(Array.isArray(ours)&&Array.isArray(theirs)){
    const b=Array.isArray(base)?base:[]
    const plain=x=>typeof x==='string'||typeof x==='number'
    if(b.every(plain)&&ours.every(plain)&&theirs.every(plain)){ // lijst van refs = verzameling
      const add=ours.filter(x=>!b.includes(x)),del=b.filter(x=>!ours.includes(x))
      const out=theirs.filter(x=>!del.includes(x));add.forEach(x=>{if(!out.includes(x))out.push(x)});return out
    }
    const f=_listKey([b,ours,theirs])
    if(f){
      const bm=new Map(b.map(x=>[x[f],x])),om=new Map(ours.map(x=>[x[f],x])),tm=new Map(theirs.map(x=>[x[f],x])),out=[]
      for(const x of ours){const id=x[f]
        if(tm.has(id))out.push(merge3(bm.get(id),x,tm.get(id)))
        else if(!bm.has(id))out.push(x)                  // nieuw bij ons
        else if(!_jeq(x,bm.get(id)))out.push(x)          // de collega verwijderde, wij wijzigden → behouden
      }
      for(const y of theirs){const id=y[f]
        if(om.has(id))continue
        if(!bm.has(id))out.push(y)                       // nieuw bij de collega
        else if(!_jeq(y,bm.get(id)))out.push(y)          // wij verwijderden, de collega wijzigde → behouden
      }
      return out
    }
  }
  return ours // dezelfde plek door beiden gewijzigd: onze (laatste) wijziging geldt
}
function mergeKey(k,base,ours,theirs){
  let out=merge3(base,ours,theirs)
  if(k==='sw_ent'&&Array.isArray(out)&&Array.isArray(ours)){
    // Een les die wíj in deze stap (her)bevestigden of aanpasten, krijgt exact onze prestaties.
    // Zo kunnen twee mensen die dezelfde les bevestigen nooit dubbele prestaties veroorzaken.
    const b=Array.isArray(base)?base:[],bm=new Map(b.map(e=>[e.id,e])),om=new Map(ours.map(e=>[e.id,e])),touched=new Set()
    ours.forEach(e=>{if(e&&e._sessRef&&(!bm.has(e.id)||!_jeq(e,bm.get(e.id))))touched.add(e._sessRef)})
    b.forEach(e=>{if(e&&e._sessRef&&!om.has(e.id))touched.add(e._sessRef)})
    if(touched.size)out=[...out.filter(e=>!touched.has(e._sessRef)),...ours.filter(e=>touched.has(e._sessRef))]
  }
  return out
}
const _ver={}      // key → updated_at van de databaseversie die wij kennen (null = rij bestaat nog niet)
const _base={}     // key → JSON-tekst van die databaseversie
const _shown={}    // key → JSON-tekst van wat ons scherm nu toont (in databasevorm)
const _unsaved={}  // key → vertrekpunt van de oudste wijziging die nog niet bewaard raakte (na een fout)
const _jobs={},_chain={}
let _applyKey=null // door App gezet: zet het scherm op een (samengevoegde of nieuwe) versie
const _busyKey=k=>!!_pending[k]||(_jobs[k]||0)>0
// Een versie die we zelf rechtstreeks lazen of schreven (Herbereken, Datumcontrole, logboek).
const _setKnown=(k,value,ts)=>{_ver[k]=ts;_base[k]=value==null?null:JSON.stringify(value);if(!_busyKey(k))_shown[k]=_base[k]}
// Schrijft alleen als de rij nog de versie `ts` heeft. Wordt de schrijfactie geweigerd terwijl de rij
// aantoonbaar NIET veranderd is (zelfde tijdstip bij nalezen), dan schrijven we alsnog: zo kan de
// controle zelf nooit het bewaren blokkeren. Is de rij wél veranderd → { ok:false }.
const _sameTs=(a,b)=>a===b||(a!=null&&b!=null&&Date.parse(a)===Date.parse(b))
async function _writeIfSame(k,value,ts){
  const r=await dbSetIf(k,value,ts)
  if(r.ok)return r
  const now=await dbGetRow(k)
  if(!_sameTs(now.ts,ts??null))return{ok:false}
  await dbSet(k,value)
  const after=await dbGetRow(k)
  return{ok:true,ts:after.ts}
}
async function _saveJob(k,ours,baseStr){
  const oursStr=JSON.stringify(ours)
  if(k in _ver&&(_base[k]??null)===(baseStr??null)){ // de database staat (voor zover wij weten) nog op ons vertrekpunt
    _recordSelf(k,ours)
    const r=await _writeIfSame(k,ours,_ver[k])
    if(r.ok){_ver[k]=r.ts;_base[k]=oursStr;return}
  }
  for(let n=0;n<5;n++){ // iemand was ons voor → nieuwste ophalen, alleen onze wijziging erop toepassen
    const row=await dbGetRow(k)
    const value=row.ts==null||row.value==null?ours:mergeKey(k,baseStr==null?undefined:JSON.parse(baseStr),ours,row.value)
    const vStr=JSON.stringify(value)
    _recordSelf(k,value)
    const r=await _writeIfSame(k,value,row.ts)
    if(r.ok){
      _ver[k]=r.ts;_base[k]=vStr
      // Scherm bijwerken met het samengevoegde resultaat — tenzij de gebruiker intussen al verder
      // werkte: dan neemt zijn volgende bewaaractie deze versie mee.
      if(vStr!==oursStr&&_shown[k]===oursStr){_shown[k]=vStr;if(_applyKey)_applyKey(k,value)}
      return
    }
  }
  throw new Error('de gegevens veranderden telkens opnieuw tijdens het bewaren. Probeer het nog eens.')
}
// Bewaaracties per onderdeel netjes na elkaar; een mislukte poging wordt bij de volgende meegenomen.
function _enqueue(k,ours,baseStr){
  _jobs[k]=(_jobs[k]||0)+1
  const run=async()=>{
    const from=k in _unsaved?_unsaved[k]:baseStr
    try{await _saveJob(k,ours,from);delete _unsaved[k]}
    catch(e){_unsaved[k]=from;_reportSaveError(k,e)}
    finally{_jobs[k]--}
  }
  return _chain[k]=(_chain[k]||Promise.resolve()).then(run)
}
const _flushKey=k=>{const p=_pending[k];if(!p)return Promise.resolve();clearTimeout(p.timer);delete _pending[k];if(!_canWrite)return Promise.resolve();return _enqueue(k,p.data,p.baseStr)}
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
      <p style={{fontSize:13.5,color:'#363029',lineHeight:1.55,margin:'0 0 10px'}}>Er liep iets mis bij het opbouwen van dit scherm. Door deze fout is er niets gewijzigd of gewist. De andere tabbladen blijven werken.</p>
      <p style={{fontSize:12,color:'#363029',margin:'0 0 16px',wordBreak:'break-word'}}>Technische melding: {String(this.state.err?.message||this.state.err)}</p>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <button onClick={()=>this.setState({err:null})} style={S.btnP}>Opnieuw proberen</button>
        <button onClick={()=>window.location.reload()} style={S.btnS}>Pagina herladen</button>
      </div>
    </div>)
  }
}
function SBadge({s}){const z=s==='zelfstandige';return <span style={{padding:'2px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:z?'#fff3e1':'#edf1fd',color:z?'#975b00':'#2b49a6'}}>{z?'Zelfstandige':'Vrijwilliger'}</span>}
function Title({t,s}){return <div style={{marginBottom:14}}><h1 style={{fontSize:26,lineHeight:1.15,fontWeight:600,color:C.deep,margin:'0 0 4px'}}>{t}</h1>{s&&<p style={{color:C.ink,fontSize:14,margin:0}}>{s}</p>}</div>}
function TypeBadge({type}){return <span style={{padding:'2px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:'#edf1fd',color:'#2b49a6'}}>{LL[type]||type}</span>}
function SPill({on,labelOn,labelOff,onClick}){return <button onClick={onClick} aria-pressed={!!on} style={{display:'inline-flex',alignItems:'center',gap:5,height:26,boxSizing:'border-box',padding:'0 10px',borderRadius:999,border:`1.5px solid ${on?C.aqua:C.ink}`,cursor:'pointer',fontWeight:600,fontSize:12,fontFamily:'inherit',background:on?C.aqua:C.white,color:C.ink,whiteSpace:'nowrap'}}>{on&&<IcoCheck size={12}/>}{on?labelOn:labelOff}</button>}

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
  const [rtDown,setRtDown]=useState(false) // geen live verbinding: wijzigingen van collega's komen niet vanzelf binnen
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
      const KEYS=['sw_inst','sw_ent','sw_sched','sw_att','sw_comm','sw_notes','sw_paid','sw_unlocked','sw_log','sw_conf','sw_holidays']
      const rowsR=await Promise.all(KEYS.map(k=>dbGetRow(k)))
      const[i,e,sc,a,c,n,p,u,lg,cf,hol]=rowsR.map(r=>r.value)
      // Planning ontbreekt terwijl er wél andere gegevens zijn → verdacht (bv. rij onzichtbaar
      // door rechten). Dan NIET stilletjes de standaardplanning aanmaken.
      const freshDb=!sc&&!i&&!e
      if(!sc&&!freshDb)throw new Error('De planning ontbreekt in de database terwijl er wel andere gegevens zijn. Uit voorzorg wordt niets aangemaakt of overschreven.')
      // Pas hier is ALLES foutloos binnen → nu pas de schermgegevens vervangen.
      // Per onderdeel onthouden welke databaseversie we kennen (voor de controle vóór bewaren).
      // Een onderdeel waarvan een eigen wijziging nog onderweg is, laten we op het scherm staan:
      // die wijziging wordt bij het bewaren samengevoegd met deze nieuwste versie.
      const free={}
      KEYS.forEach((k,x)=>{_ver[k]=rowsR[x].ts;_base[k]=rowsR[x].value==null?null:JSON.stringify(rowsR[x].value);free[k]=!_busyKey(k);if(free[k])_shown[k]=_base[k]})
      if(i&&free.sw_inst)setInst(migrateInst(i))
      if(e&&free.sw_ent)setEntries(e)
      if(a&&free.sw_att)setAtt(a) // niet over een getypte wijziging heen die nog moet vertrekken
      if(c&&free.sw_comm)setComm(c);if(n&&free.sw_notes)setNotes(n);if(p&&free.sw_paid)setPaid(p);if(u&&free.sw_unlocked)setUnlocked(u)
      if(lg&&free.sw_log)setLog(lg)
      if(cf&&free.sw_conf)setConf(cf)
      if(hol&&free.sw_holidays)setHolidays(normHolidays(hol)) // rij bestaat nog niet → standaardlijst blijft gelden (er wordt niets aangemaakt)
      let schedWrite=null
      if(sc){const m=migrateSchedData(sc);if(free.sw_sched||Array.isArray(sc))setSched(m);if(Array.isArray(sc))schedWrite=m}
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
    let alive=true,wasDown=false,hiddenAt=0
    const refreshQuiet=()=>{if(alive&&_canWrite)loadAll().catch(()=>{})}
    _applyKey=(k,v)=>{
      if(!alive)return
      if(k==='sw_inst')setInst(migrateInst(v))
      else if(k==='sw_ent')setEntries(v)
      else if(k==='sw_sched')setSched(migrateSchedData(v))
      else if(k==='sw_att')setAtt(v)
      else if(k==='sw_comm')setComm(v)
      else if(k==='sw_notes')setNotes(v)
      else if(k==='sw_paid')setPaid(v)
      else if(k==='sw_unlocked')setUnlocked(v)
      else if(k==='sw_log')setLog(v)
      else if(k==='sw_conf')setConf(v)
      else if(k==='sw_holidays')setHolidays(normHolidays(v))
      setLastSync(new Date())
    }
    const channel=supabase.channel('swimpay-rt').on('postgres_changes',{event:'*',schema:'public',table:'app_data'},({new:row})=>{
      if(!row||!row.id||typeof row.value!=='string')return // DELETE of onvolledige melding → negeren
      if(!_canWrite)return // eerste lading nog niet (goed) gebeurd — die haalt sowieso de nieuwste versie op
      if(_isSelfEcho(row.id,row.value))return // onze eigen schrijfactie die terugkaatst — negeren, anders springen velden terug
      let v;try{v=JSON.parse(row.value)}catch{console.error('Ongeldige realtime-data voor',row.id);return}
      // Onthouden dat de database nu deze versie heeft (ook als we ze nog niet tonen).
      if(row.updated_at)_ver[row.id]=row.updated_at
      _base[row.id]=JSON.stringify(v)
      if(_busyKey(row.id))return // eigen wijziging onderweg: die wordt bij het bewaren samengevoegd met deze versie
      _shown[row.id]=_base[row.id]
      _applyKey(row.id,v)
    }).subscribe(status=>{
      if(!alive)return
      if(status==='SUBSCRIBED'){setRtDown(false);if(wasDown){wasDown=false;refreshQuiet()}} // verbinding terug → meteen de nieuwste gegevens halen
      else if(status==='CHANNEL_ERROR'||status==='TIMED_OUT'||status==='CLOSED'){wasDown=true;setRtDown(true)}
    })
    // Gebufferde writes altijd wegschrijven vóór de pagina verdwijnt/verbergt;
    // en bij terugkeer naar een tabblad dat een tijd verborgen was: eerst verversen.
    const onVis=()=>{
      if(document.visibilityState==='hidden'){hiddenAt=Date.now();_flushAll()}
      else if(hiddenAt&&Date.now()-hiddenAt>30000){hiddenAt=0;refreshQuiet()}
    }
    const onOnline=()=>{setRtDown(false);refreshQuiet()},onOffline=()=>setRtDown(true)
    document.addEventListener('visibilitychange',onVis)
    window.addEventListener('beforeunload',_flushAll)
    window.addEventListener('online',onOnline);window.addEventListener('offline',onOffline)
    return()=>{alive=false;_applyKey=null;supabase.removeChannel(channel);document.removeEventListener('visibilitychange',onVis);window.removeEventListener('beforeunload',_flushAll);window.removeEventListener('online',onOnline);window.removeEventListener('offline',onOffline);_flushAll();_onSaveError=null}
  },[])

  // Lokale state wordt ALTIJD meteen bijgewerkt (geen typvertraging).
  // sw_att (urenvelden e.d.) gaat gebufferd naar Supabase; al de rest direct.
  // Lukt het opslaan niet, dan verschijnt bovenaan een rode melding.
  const sv=async(k,d,fn)=>{
    if(!_canWrite){alert('⚠ De gegevens zijn nog niet (correct) geladen — er kan nog niets opgeslagen worden.');return}
    fn(d)
    // Vertrekpunt = wat het scherm toonde vóór deze wijziging; alleen het verschil daarmee is "onze wijziging".
    const baseStr=_pending[k]?_pending[k].baseStr:(k in _shown?_shown[k]:null)
    _shown[k]=JSON.stringify(d)
    if(DEBOUNCED_KEYS.includes(k)){
      if(_pending[k])clearTimeout(_pending[k].timer)
      _pending[k]={data:d,baseStr,timer:setTimeout(()=>_flushKey(k),600)}
    }else await _enqueue(k,d,baseStr)
  }

  // Logboek: altijd eerst de actuele versie ophalen. Lukt dat niet, dan schrijven we
  // NIET (anders zou het volledige logboek vervangen worden door één regel).
  const addLog=async(action,description)=>{
    if(!_canWrite)return
    let user='Onbekend';try{user=localStorage.getItem('sw_username')||'Onbekend'}catch{}
    const entry={id:uid(),timestamp:new Date().toISOString(),user,action,description}
    try{
      for(let n=0;;n++){
        const row=await dbGetRow('sw_log')
        const newLog=[entry,...(Array.isArray(row.value)?row.value:[])].slice(0,2000)
        _recordSelf('sw_log',newLog)
        const r=await _writeIfSame('sw_log',newLog,row.ts) // lukt alleen als niemand intussen een regel toevoegde
        if(r.ok){setLog(newLog);_setKnown('sw_log',newLog,r.ts);break}
        if(n>=5)throw new Error('het logboek veranderde telkens opnieuw tijdens het bewaren')
      }
    }catch(e){_reportSaveError('sw_log',e)}
  }

  const confirmName=()=>{
    if(!nameInput.trim())return
    try{localStorage.setItem('sw_username',nameInput.trim())}catch{}
    setUsername(nameInput.trim())
  }
  // Vanuit Dashboard of Maandoverzicht rechtstreeks naar een week en locatie in Overzicht lessen.
  const gotoLes=({week,loc})=>{if(week)stickyPut('ov_week',week);if(loc)stickyPut('ov_loc',loc);_flushAll();setTab('overzicht')}
  const TABS=[{k:'dashboard',l:'Dashboard',s:'Dashboard'},{k:'overzicht',l:'Overzicht lessen',s:'Lessen'},{k:'uren',l:'Uren invoeren',s:'Uren'},{k:'maand',l:'Maandoverzicht',s:'Maand'},{k:'notities',l:'Notities',s:'Notities'},{k:'lsg',l:'Lesgevers',s:'Lesgevers'},{k:'logboek',l:'Logboek',s:'Logboek'}]

  return(
    <div className="app-schil" style={{fontFamily:FONT,minHeight:'100vh',background:C.tint,color:C.ink}}>
      <style>{APP_CSS}</style>
      <header className="app-kop" style={{background:C.deep,zIndex:50}}>
        <img className="app-logo" src="/logo-zwemschool-wit.png" alt="Impact Zwemschool"/>
        <nav aria-label="Hoofdmenu">
          {TABS.map(t=><button key={t.k} className="app-tab" onClick={()=>{_flushAll();setTab(t.k)}} aria-current={tab===t.k?'page':undefined} aria-label={t.l} title={t.l}><span className="app-ico"><NavIco k={t.k}/></span><span>{t.s}</span></button>)}
        </nav>
        <span className="app-rest"/>
        <div className="app-status">
          {syncing&&<span>Bezig met bewaren…</span>}
          {lastSync&&!syncing&&<span>Alles bewaard om {fmtTimeBE(lastSync)}</span>}
          {username&&<span className="app-naam" title={username}>{username}</span>}
        </div>
      </header>
      <div className="app-inhoud">
      {rtDown&&loadState==='ok'&&<div role="status" style={{background:'#fff3e1',borderBottom:'2px solid #ffbd59',color:C.ink,padding:'8px 26px',fontSize:13,display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
        <b style={{fontWeight:600}}>Geen live verbinding.</b>
        <span>Wijzigingen van collega's verschijnen nu niet vanzelf. Bewaren blijft veilig: de app haalt eerst de nieuwste versie op.</span>
        <button onClick={()=>loadAll().catch(()=>{})} style={{...S.btnS,marginLeft:'auto',padding:'5px 12px',fontSize:12.5}}>Nu verversen</button>
      </div>}
      {saveErr&&loadState==='ok'&&<div role="alert" style={{background:'#fef2f2',borderBottom:'2px solid #dc2626',color:'#991b1b',padding:'10px 26px',fontSize:13,display:'flex',alignItems:'center',gap:12,flexWrap:'wrap'}}>
        <b>⚠ Opslaan mislukt ({saveErr.what}) — je laatste wijziging hieraan staat mogelijk NIET in de database.</b>
        <span style={{fontSize:12,opacity:0.85}}>{saveErr.msg}</span>
        <span style={{marginLeft:'auto',display:'flex',gap:8}}>
          <button onClick={()=>window.location.reload()} style={{...S.btnSmK,background:'#dc2626',color:'#fff'}}>Pagina herladen</button>
          <button onClick={()=>setSaveErr('')} style={{...S.btnSm,background:'#fff',color:'#991b1b',border:'1px solid #fca5a5'}}>Sluiten</button>
        </span>
      </div>}
      {loadState!=='ok'&&<LoadScreen state={loadState} error={loadErr} onRetry={()=>loadAll({initial:true})}/>}
      {loadState==='ok'&&<main style={{padding:'20px 24px 40px',maxWidth:1240,margin:'0 auto'}}>
        <ErrorBoundary key={tab}>
        {tab==='dashboard'&&<Dashboard onGoto={gotoLes} sched={sched} att={att} inst={inst} comm={comm} entries={entries} unlocked={unlocked} conf={conf} holidays={holidays} onSaveComm={d=>sv('sw_comm',d,setComm)} onSaveAtt={d=>sv('sw_att',d,setAtt)} onSaveUnlocked={d=>sv('sw_unlocked',d,setUnlocked)} onSaveConf={d=>sv('sw_conf',d,setConf)} onLog={addLog}/>}
        {tab==='overzicht'&&<Overzicht sched={sched} inst={inst} entries={entries} att={att} unlocked={unlocked} conf={conf} holidays={holidays} onSaveHolidays={d=>sv('sw_holidays',{v:1,items:d},()=>setHolidays(d))} onSaveEntries={d=>sv('sw_ent',d,setEntries)} onSaveAtt={d=>sv('sw_att',d,setAtt)} onSaveSched={d=>sv('sw_sched',d,setSched)} onSaveUnlocked={d=>sv('sw_unlocked',d,setUnlocked)} onSaveConf={d=>sv('sw_conf',d,setConf)} onLog={addLog}/>}
        {tab==='uren'&&<Uren inst={inst} entries={entries} sched={sched} onSave={d=>sv('sw_ent',d,setEntries)} onLog={addLog}/>}
        {tab==='maand'&&<Maand inst={inst} entries={entries} paid={paid} sched={sched} att={att} conf={conf} unlocked={unlocked} holidays={holidays} onGoto={gotoLes} onSavePaid={d=>sv('sw_paid',d,setPaid)} onRefresh={()=>loadAll()} onApplied={({entries:e,conf:c})=>{if(e)setEntries(e);if(c)setConf(c)}} onLog={addLog}/>}
        {tab==='notities'&&<Notities sched={sched} att={att} inst={inst} notes={notes} onSaveNotes={d=>sv('sw_notes',d,setNotes)} onLog={addLog}/>}
        {tab==='lsg'&&<Lesgevers inst={inst} onSave={d=>sv('sw_inst',d,setInst)} onLog={addLog}/>}
        {tab==='logboek'&&<Logboek log={log} username={username} onChangeUser={()=>{try{localStorage.removeItem('sw_username')}catch{};setUsername('');setNameInput('')}}/>}
        </ErrorBoundary>

      {/* Username modal */}
      {!username&&(
        <div style={{position:'fixed',inset:0,background:'rgba(10,20,35,0.82)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:1000,padding:20}}>
          <div style={{background:'#fff',borderRadius:14,padding:32,width:'100%',maxWidth:380,boxShadow:'0 20px 60px rgba(0,0,0,0.3)',textAlign:'center'}}>
            <div style={{fontSize:34,marginBottom:10}}>🏊</div>
            <h2 style={{fontSize:20,fontWeight:700,color:'#363029',margin:'0 0 6px'}}>SwimPay</h2>
            <p style={{fontSize:13,color:'#363029',margin:'0 0 20px'}}>Wie ben jij? Je naam wordt gebruikt in het logboek.</p>
            <input autoFocus value={nameInput} onChange={e=>setNameInput(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')confirmName()}} placeholder="Jouw naam..." style={{...ii,padding:'10px 14px',fontSize:14,marginBottom:12,textAlign:'center'}}/>
            <button onClick={confirmName} disabled={!nameInput.trim()} style={{...S.btnP,width:'100%',padding:'10px',fontSize:14,opacity:nameInput.trim()?1:0.4}}>Doorgaan →</button>
          </div>
        </div>
      )}
      </main>}
      </div>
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
    <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:'90px 20px',color:'#363029',textAlign:'center'}}>
      <div style={{fontSize:34,marginBottom:12}}>🏊</div>
      <div style={{fontSize:15,fontWeight:600}}>Gegevens laden…</div>
      {slow&&<div style={{fontSize:12,color:'#363029',marginTop:8,maxWidth:380}}>Dit duurt langer dan normaal. Na 45 seconden zonder antwoord krijg je een foutmelding met meer uitleg.</div>}
    </div>
  )
  return(
    <div style={{maxWidth:560,margin:'60px auto',padding:'0 20px'}}>
      <div style={{background:'#fff',border:'1.5px solid #fca5a5',borderRadius:14,padding:26}}>
        <div style={{fontSize:30,marginBottom:8}}>⚠️</div>
        <h2 style={{fontSize:19,fontWeight:700,color:'#363029',margin:'0 0 6px'}}>De gegevens konden niet geladen worden</h2>
        <p style={{fontSize:13,color:'#363029',margin:'0 0 14px',lineHeight:1.5}}>Er is <b>niets gewijzigd</b> in de database. Meestal komt dit door de internetverbinding, een adblocker of een (werk/school)netwerk dat de database tegenhoudt.</p>
        <div style={{fontSize:12,background:'#fef2f2',color:'#991b1b',borderRadius:8,padding:'9px 11px',marginBottom:16,wordBreak:'break-word'}}>{error||'Onbekende fout'}</div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
          <button onClick={onRetry} style={{...S.btnP,padding:'9px 16px'}}>Opnieuw proberen</button>
          <button onClick={copy} style={{...S.btnSm,padding:'9px 14px',background:'#edf1fd',color:'#363029'}}>{copied?'✓ Gekopieerd':'Foutmelding kopiëren'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── DASHBOARD ───────────────────────────────────────────────────────────────
function Dashboard({onGoto,sched,att,inst,comm,entries,unlocked,conf,holidays,onSaveComm,onSaveAtt,onSaveUnlocked,onSaveConf,onLog}){
  const _tb=todayBE()
  const[viewMonth,setViewMonth]=useSticky('d_mo',+_tb.slice(5,7)-1,v=>Number.isInteger(v)&&v>=0&&v<=11)
  const[viewYear,setViewYear]=useSticky('d_yr',+_tb.slice(0,4),v=>Number.isInteger(v)&&v>=2025&&v<=2100)
  // Overzicht per week: welke lessen moeten nog bevestigd worden? Laatste 6 weken, alleen tonen.
  const refs=useMemo(()=>refSetOf(entries),[entries])
  const wkRows=useMemo(()=>{
    const mon=getMon(_tb),out=[]
    for(let k=0;k<6;k++){
      const wk=addDays(mon,-7*k),t=weekTodo(sched,wk,refs,conf,unlocked,holidays),vacs=vacationsInWeek(holidays,wk)
      out.push({wk,end:addDays(wk,6),n:t.length,done:t.filter(x=>x.done).length,open:t.filter(x=>!x.done&&x.date<=_tb),later:t.filter(x=>!x.done&&x.date>_tb).length,vac:t.length===0&&vacs.length?vacs[0].name:''})
    }
    return out
  },[sched,refs,conf,unlocked,holidays,_tb])
  const waitN=wkRows.reduce((t,r)=>t+r.open.length,0)
  // Een week die helemaal klaar is, kan je wegklikken. Staat er later toch weer een les open, dan komt ze vanzelf terug.
  const[hidWk,setHidWk]=useState(klaarGet)
  const wkKlaar=r=>r.n>0&&r.open.length===0&&r.later===0
  const hiddenWk=wkRows.filter(r=>wkKlaar(r)&&hidWk.includes(r.wk))
  const hideWk=wk=>{const n=[...new Set([...hidWk,wk])].filter(w=>wkRows.some(r=>r.wk===w));setHidWk(n);klaarPut(n)}
  const showWk=()=>{setHidWk([]);klaarPut([])}
  const oldN=wkRows.reduce((t,r)=>t+r.open.filter(x=>x.date<addDays(_tb,-7)).length,0)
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
    <div style={{display:'flex',flexWrap:'wrap',justifyContent:'space-between',alignItems:'flex-start',gap:'0 16px'}}>
      <div style={{flex:'1 1 320px',minWidth:0}}><Title t="Dashboard" s={<><b style={{fontWeight:600}}>{commOpen} {commOpen===1?'vervanging wacht':'vervangingen wachten'}</b> nog op communicatie, <b style={{fontWeight:600}}>{consec.length} {consec.length===1?'lesgever is':'lesgevers zijn'}</b> meerdere weken afwezig en er {single.length===1?'is':'zijn'} <b style={{fontWeight:600}}>{single.length} {single.length===1?'losse afwezigheid':'losse afwezigheden'}</b> in {MNL[viewMonth].toLowerCase()}.</>}/></div>
      <div style={{display:'flex',gap:8,alignItems:'center',marginBottom:14}}>
        <select value={viewMonth} onChange={e=>setViewMonth(+e.target.value)} style={{...S.inp,padding:'6px 10px'}}>{MNL.map((m,i)=><option key={i} value={i}>{m}</option>)}</select>
        <select value={viewYear} onChange={e=>setViewYear(+e.target.value)} style={{...S.inp,width:82,padding:'6px 10px'}}>{yearOpts().map(y=><option key={y}>{y}</option>)}</select>
      </div>
    </div>
    <div style={{display:'flex',flexWrap:'wrap',alignItems:'stretch',gap:16,marginBottom:16}}>
    <section aria-labelledby="ntb-titel" style={{...S.card,padding:0,overflow:'hidden',flex:'3 1 520px',minWidth:0,marginBottom:0}}>
      <div style={{display:'flex',alignItems:'baseline',justifyContent:'space-between',gap:12,flexWrap:'wrap',padding:'10px 20px',background:C.deep,color:C.white}}>
        <h2 id="ntb-titel" style={{margin:0,fontSize:17,fontWeight:600}}>Nog te bevestigen</h2>
        <span style={{fontSize:13}}>laatste 6 weken</span>
      </div>
      <div style={{padding:'10px 20px 6px'}}>
      <p style={{margin:'0 0 8px',fontSize:14}}>{waitN===0?'Alle lessen tot en met vandaag zijn bevestigd.':<><b style={{fontWeight:600}}>{waitN} {waitN===1?'les wacht':'lessen wachten'}</b> op bevestiging{oldN>0?`, ${oldN} daarvan ${oldN===1?'is':'zijn'} ouder dan een week`:''}.</>}</p>
      {wkRows.filter(r=>!hiddenWk.includes(r)).map(r=><div key={r.wk} style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:'4px 14px',padding:'6px 0',minHeight:36,borderTop:`1px solid ${C.line}`}}>
        <div style={{flex:'0 0 150px',fontSize:14,lineHeight:1.25,fontWeight:r.n?600:400}}>{fmtShort(r.wk)} – {fmtShort(r.end)}{r.wk===wkRows[0].wk&&<span style={{display:'block',fontWeight:400,fontSize:12.5}}>deze week</span>}</div>
        {r.n===0?<div style={{flex:1,fontSize:14}}>{r.vac?`${r.vac}, geen les`:'Geen lessen gepland'}</div>:<>
          <div aria-hidden="true" style={{flex:'0 0 92px',height:10,boxSizing:'border-box',borderRadius:999,background:C.tint,border:`1px solid ${C.deep}`,overflow:'hidden'}}><div style={{width:`${Math.round(100*r.done/r.n)}%`,height:'100%',background:C.deep}}/></div>
          <div style={{flex:'0 0 80px',fontSize:14,fontWeight:600}}>{r.done} van {r.n}</div>
          <div style={{flex:1,display:'flex',justifyContent:'flex-end',flexWrap:'wrap',gap:6}}>
            {wkKlaar(r)&&<button onClick={()=>hideWk(r.wk)} aria-label={`Klaar, week ${fmtShort(r.wk)} – ${fmtShort(r.end)} verbergen`} title="Klik om deze afgewerkte week te verbergen" style={{display:'inline-flex',alignItems:'center',gap:5,height:28,boxSizing:'border-box',padding:'0 11px',borderRadius:999,border:`1.5px solid ${C.aqua}`,background:C.aqua,color:C.ink,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}><IcoCheck size={12}/>Klaar</button>}
            {r.open.length===0&&r.later>0&&<span style={{fontSize:13.5}}>{r.later} {r.later===1?'les moet':'lessen moeten'} nog plaatsvinden</span>}
            {r.open.slice(0,2).map(o=><button key={o.ref} onClick={()=>onGoto&&onGoto({week:r.wk,loc:o.locId})} title={`Open ${o.locName}, ${o.dag.toLowerCase()} ${fmtShort(o.date)} in Overzicht lessen`} style={{height:30,padding:'0 12px',borderRadius:10,border:`1.5px solid ${C.deep}`,background:C.deep,color:C.white,fontSize:12.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>{o.locName}, {o.dag.slice(0,2).toLowerCase()}</button>)}
            {r.open.length>2&&<button onClick={()=>onGoto&&onGoto({week:r.wk,loc:r.open[2].locId})} title="Open deze week in Overzicht lessen" style={{height:30,padding:'0 12px',borderRadius:10,border:`1.5px solid ${C.deep}`,background:C.deep,color:C.white,fontSize:12.5,fontWeight:600,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>en {r.open.length-2} andere</button>}
          </div>
        </>}
      </div>)}
      {hiddenWk.length>0&&<div data-verborgen="1" style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:'4px 12px',padding:'8px 0',borderTop:`1px solid ${C.line}`,fontSize:13.5}}>
        <span>{hiddenWk.length} afgewerkte {hiddenWk.length===1?'week':'weken'} verborgen</span>
        <button onClick={showWk} style={S.btnSm}>Toon opnieuw</button>
      </div>}
      </div>
    </section>
    <section aria-labelledby="mwa-titel" style={{...S.card,padding:'12px 18px',flex:'2 1 320px',minWidth:0,marginBottom:0}}>
      <h2 id="mwa-titel" style={{margin:'0 0 2px',fontSize:17,fontWeight:600}}>Meerdere weken afwezig</h2>
      <p style={{fontSize:13,margin:'0 0 8px'}}>{MNL[viewMonth]} {viewYear}: meerdere weken na elkaar afwezig op dezelfde les.</p>
      {consec.length===0?<p style={{fontSize:14,margin:0,padding:'8px 0',borderTop:`1px solid ${C.line}`}}>Niemand is deze maand meerdere weken na elkaar afwezig.</p>:
        consec.map((g,i)=><div key={i} style={{borderTop:`1px solid ${C.line}`,padding:'8px 0'}}>
          <div style={{display:'flex',justifyContent:'space-between',gap:10,fontSize:14}}><b style={{fontWeight:600}}>{g.name}</b><span style={{whiteSpace:'nowrap'}}>{g.weeks.length} keer afwezig</span></div>
          <div style={{fontSize:13,marginBottom:6}}>{g.locName}, {(g.dag||'').toLowerCase()}</div>
          <div style={{display:'flex',flexWrap:'wrap',gap:6}}>{g.weeks.map((w,j)=>({w,s:g.subs[j]})).sort((a,b)=>a.w.localeCompare(b.w)).map(({w,s},j)=>s
            ?<PillOk key={j}>{fmtShort(getDayDate(w,g.dag))}, {s} vervangt</PillOk>
            :<span key={j} style={{display:'inline-block',padding:'2px 10px',borderRadius:999,border:`1.5px solid ${C.ink}`,background:C.white,fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}>{fmtShort(getDayDate(w,g.dag))}, nog geen vervanger</span>)}</div>
        </div>)}
    </section>
    </div>

    {vacAbs.length>0&&<div style={{fontSize:12.5,color:'#363029',background:'#ffffff',border:'1px solid #b5f0f0',borderRadius:12,padding:'7px 12px',marginBottom:14,display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
      <span>🏖 {vacAbs.length} afwezigheid{vacAbs.length===1?'':'en'} in een schoolvakantie {showVac?'worden nu meegeteld':'niet getoond: er is dan geen les, dus geen opvolging nodig'}.</span>
      <button onClick={()=>setShowVac(!showVac)} style={{...S.btnSm,marginLeft:'auto',background:'#fff',color:'#363029',border:'1px solid #b5f0f0',fontSize:11}}>{showVac?'Verbergen':'Toon'}</button>
    </div>}

    {/* COMM TABLE */}
    <div style={S.card}>
      <div style={{display:'flex',alignItems:'baseline',flexWrap:'wrap',gap:'2px 12px',marginBottom:4}}>
        <h2 style={{fontSize:17,fontWeight:600,margin:0}}>Communicatie en contracten bij vervangingen</h2>
        <span style={{fontSize:13.5}}>{commRows.length} open</span>
      </div>
      <p style={{fontSize:13,color:'#363029',margin:'0 0 12px'}}>Staan de drie stappen op verzonden, dan kan je de rij bevestigen en verdwijnt ze uit de lijst. Een vervanger die je hier invult, staat ook in Overzicht lessen.</p>
      {commRows.length===0?<p style={{color:'#363029',fontSize:13,textAlign:'center',padding:'14px 0'}}>✓ Alles afgehandeld</p>:
        <div style={{overflowX:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
            <thead><tr style={{background:'#2b49a6'}}>{['Datum','Dag','Locatie','Sessie','Afwezige','Vervanger','Overeenkomst','Contact ouders','Niveaus',''].map(h=><th key={h} style={{...S.th,color:'#ffffff',padding:'9px 12px',...(h===''?STK:{})}}>{h}</th>)}</tr></thead>
            <tbody>{commRows.map((a,i)=>{
              const c=getC(a.key);const ok=c.overeenkomst&&c.contactOuders&&c.niveaus
              return(<tr key={a.key} style={{borderBottom:'1px solid #edf1fd',background:i%2?'#ffffff':'#fff'}}>
                <td style={{...S.td,fontWeight:600,color:'#363029',whiteSpace:'nowrap'}}>{fmtShort(a.date)}{vacationOn(holidays,a.date)&&<span title={vacationOn(holidays,a.date).name} style={{marginLeft:5}}>🏖</span>}</td>
                <td style={S.td}>{a.dag}</td>
                <td style={{...S.td,fontWeight:500}}>{a.locName}</td>
                <td style={S.td}><TypeBadge type={a.type}/></td>
                <td style={{...S.td,fontWeight:600}}>{a.name}{a.memberRole&&a.memberRole!=='lesgever'&&<span style={{marginLeft:5,fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[a.memberRole]?.[0]||'#edf1fd',color:RC[a.memberRole]?.[1]||'#363029',fontWeight:600}}>{a.memberRole}</span>}</td>
                <td style={{...S.td,minWidth:175}}>
                  <div style={{display:'flex',alignItems:'center',gap:5}}>
                    <input list={`sl-${i}`} value={a.sub} onChange={e=>updateSub(a.key,e.target.value)} onBlur={e=>{const v=e.target.value.trim();if(v)onLog('vervanger_dashboard',`Vervanger '${v}' via dashboard ingevuld voor ${a.name} @ ${a.locName} (${fmtShort(a.date)})`)}} placeholder="Naam vervanger..." title={a.sub&&!inames.includes(a.sub.trim())?'⚠ Deze naam staat niet in Lesgevers — er kunnen geen uren voor aangemaakt worden':''} style={{...S.inp,width:160,padding:'4px 8px',background:a.sub?(inames.includes(a.sub.trim())?'#edf1fd':'#fef2f2'):'#fff3e1',borderColor:a.sub?(inames.includes(a.sub.trim())?'#b5f0f0':'#dc2626'):'#ffbd59',color:a.sub?(inames.includes(a.sub.trim())?'#363029':'#991b1b'):'#975b00'}}/>
                    <datalist id={`sl-${i}`}>{inames.map(n=><option key={n} value={n}/>)}</datalist>
                  </div>
                </td>
                <td style={{...S.td,whiteSpace:'nowrap'}}><SPill on={c.overeenkomst} labelOn="Verzonden" labelOff="Niet aangemaakt" onClick={()=>setC(a.key,{overeenkomst:!c.overeenkomst})}/></td>
                <td style={{...S.td,whiteSpace:'nowrap'}}><SPill on={c.contactOuders} labelOn="Verzonden" labelOff="Niet verzonden" onClick={()=>setC(a.key,{contactOuders:!c.contactOuders})}/></td>
                <td style={{...S.td,whiteSpace:'nowrap'}}><SPill on={c.niveaus} labelOn="Verzonden" labelOff="Niet doorgegeven" onClick={()=>setC(a.key,{niveaus:!c.niveaus})}/></td>
                <td style={{...S.td,whiteSpace:'nowrap',...STK}}>
                  <button onClick={()=>ok&&confirmC(a.key)} title={ok?'Bevestig':'Eerst alle 3 afvinken'} style={{padding:'5px 10px',borderRadius:7,border:'none',cursor:ok?'pointer':'not-allowed',fontWeight:600,fontSize:11,fontFamily:'inherit',background:ok?'#2b49a6':'#edf1fd',color:ok?'#b5f0f0':'#363029',whiteSpace:'nowrap'}}>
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
          <span style={{fontSize:14,fontWeight:700,color:'#363029'}}>Bevestigde vervangingen</span>
          <span style={{fontSize:12,color:'#363029',marginLeft:2}}>{doneRows.length} afgehandeld</span>
          <span style={{marginLeft:'auto',fontSize:13,color:'#363029'}}>{showDone?'▲ Verbergen':'▼ Tonen'}</span>
        </button>
        {showDone&&<div style={{marginTop:12,overflowX:'auto'}}>
          <p style={{fontSize:12,color:'#363029',marginBottom:10,margin:'0 0 10px'}}>Klik op "Heropenen" als een bevestigde vervanging toch nog gewijzigd moet worden.</p>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
            <thead><tr style={{background:'#ffffff'}}>{['Datum','Dag','Locatie','Sessie','Afwezige','Vervanger',''].map(h=><th key={h} style={{...S.th,padding:'8px 12px'}}>{h}</th>)}</tr></thead>
            <tbody>{doneRows.map((a,i)=>(
              <tr key={a.key} style={{borderBottom:'1px solid #ffffff',background:i%2?'#ffffff':'#fff'}}>
                <td style={{...S.td,color:'#363029',fontSize:12,whiteSpace:'nowrap'}}>{fmtShort(a.date)}</td>
                <td style={S.td}>{a.dag}</td>
                <td style={{...S.td,fontWeight:500}}>{a.locName}</td>
                <td style={S.td}><TypeBadge type={a.type}/></td>
                <td style={{...S.td,fontWeight:600}}>{a.name}{a.memberRole&&a.memberRole!=='lesgever'&&<span style={{marginLeft:5,fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[a.memberRole]?.[0]||'#edf1fd',color:RC[a.memberRole]?.[1]||'#363029',fontWeight:600}}>{a.memberRole}</span>}</td>
                <td style={S.td}>{a.sub?<span style={{padding:'2px 8px',borderRadius:20,fontSize:12,fontWeight:600,background:'#b5f0f0',color:'#363029'}}>{a.sub}</span>:<span style={{color:'#363029',fontSize:12}}>—</span>}</td>
                <td style={{...S.td,whiteSpace:'nowrap'}}>
                  <button onClick={()=>{onLog('comm_heropend',`Vervanging heropend voor ${a.name} @ ${a.locName} (${fmtShort(a.date)})`);onSaveComm({...comm,[a.key]:{...getC(a.key),done:false}})}} style={{...S.btnSmK,background:'#fff3e1',color:'#975b00',fontSize:12}}>↩ Heropenen</button>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>}
      </div>
    )}
    {/* SINGLE */}
    {single.length>0&&<div style={S.card}>
      <h2 style={{fontSize:17,fontWeight:600,margin:'0 0 10px'}}>Losse afwezigheden in {MNL[viewMonth].toLowerCase()} {viewYear}</h2>
      <div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
        <thead><tr style={{borderBottom:'2px solid #edf1fd'}}>{['Naam','Locatie','Dag','Sessie','Datum','Vervanger','Notitie'].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
        <tbody>{single.map((g,i)=>(<tr key={i} style={{borderBottom:'1px solid #ffffff',background:i%2?'#ffffff':'#fff'}}>
          <td style={{...S.td,fontWeight:600}}>{g.name}{g.memberRole&&g.memberRole!=='lesgever'&&<span style={{marginLeft:5,fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[g.memberRole]?.[0]||'#edf1fd',color:RC[g.memberRole]?.[1]||'#363029',fontWeight:600}}>{g.memberRole}</span>}</td><td style={S.td}>{g.locName}</td><td style={S.td}>{g.dag}</td><td style={S.td}><TypeBadge type={g.type}/></td>
          <td style={S.td}>{fmtShort(getDayDate(g.weeks[0],g.dag))}</td>
          <td style={S.td}>{g.subs[0]?<span style={{padding:'2px 8px',borderRadius:20,fontSize:12,fontWeight:600,background:'#b5f0f0',color:'#363029'}}>{g.subs[0]}</span>:<span style={{padding:'2px 8px',borderRadius:20,fontSize:12,fontWeight:600,background:'#fee2e2',color:'#dc2626'}}>Geen</span>}</td>
          <td style={{...S.td,color:'#363029',fontStyle:g.notes&&g.notes[0]?'normal':'italic',maxWidth:180,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={g.notes&&g.notes[0]?g.notes[0]:''}>{g.notes&&g.notes[0]?g.notes[0]:'—'}</td>
        </tr>))}</tbody>
      </table></div>
    </div>}
  </div>)
}

// ─── OVERZICHT LESSEN ────────────────────────────────────────────────────────
function Overzicht({sched,inst,entries,att,unlocked,conf,holidays,onSaveHolidays,onSaveEntries,onSaveAtt,onSaveSched,onSaveUnlocked,onSaveConf,onLog}){
  const thisMonday=getMon(todayBE())
  const[week,setWeek]=useSticky('ov_week',thisMonday,v=>_isYMD(v)&&getMon(v)===v)
  const[loc,setLoc]=useSticky('ov_loc',()=>schedFor(sched,getMon(todayBE()))[0]?.locId||'',v=>typeof v==='string')
  const[toast,setToast]=useState(null)       // melding in de app na bevestigen
  const[openConf,setOpenConf]=useState({})   // bevestigde lessen die opengeklapt zijn (alleen kijken)
  const notify=(t,s2)=>setToast({t,s:s2,id:Date.now()})
  useEffect(()=>{if(!toast)return;const h=setTimeout(()=>setToast(null),12000);return()=>clearTimeout(h)},[toast])
  const refs=useMemo(()=>refSetOf(entries),[entries])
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
  // Controlevraag bij aanwezig/afwezig zetten. `aw` bevat alleen wie en welke les; pas bij "… zetten" wordt er
  // iets bewaard, met de aanwezigheid zoals ze op dat moment is (een collega kan intussen iets gewijzigd hebben).
  const[aw,setAw]=useState(null)
  const closeAw=()=>{const x=aw;setAw(null);if(x&&x.el)setTimeout(()=>{try{if(x.el.isConnected)x.el.focus()}catch{}},0)}
  const doAw=()=>{
    const x=aw;if(!x)return
    closeAw()
    if(x.week!==week||x.loc!==loc)return
    if(isConf(x.sessId)&&!(unlocked||[]).includes(sessRef(x.sessId))){notify('Niets gewijzigd.','Deze les is intussen bevestigd. Kies Wijzigen om aan te passen.');return}
    if(x.kind==='afwezig'){
      onLog('afwezig',`${x.label} → afwezig gemarkeerd`)
      setMA(x.sessId,x.name,x.role,x.defH,{aanwezig:false})
    }else{
      const cur=getAtt(x.sessId,x.name,x.role,x.defH),hasSub=cur.sub&&cur.sub.trim()
      onLog('aanwezig',`${x.label} → terug aanwezig${hasSub?' (vervanger '+cur.sub+' verwijderd)':''}`)
      setMA(x.sessId,x.name,x.role,x.defH,{aanwezig:true,sub:'',note:'',hours:x.defH.toString()})
    }
  }
  useEffect(()=>{
    if(!aw)return
    const f=e=>{if(e.key==='Escape')closeAw()}
    window.addEventListener('keydown',f);return()=>window.removeEventListener('keydown',f)
  },[aw])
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
      notify(`${sess.dag} ${LL[sess.type]||sess.type} bevestigd.`,`${nTxt}, ${hTxt} naar het maandoverzicht.`)
    } else {
      // Sessie afgelast of iedereen op 0 uren → markeer als bevestigd zonder entries
      const newConf=[...(conf||[]).filter(r=>r!==ref),ref]
      onSaveConf(newConf)
      if(isRedo)onSaveUnlocked(unlocked.filter(r=>r!==ref))
      onLog('sessie_bevestigd',`${curLoc.name} – ${sess.dag} ${LL[sess.type]||sess.type} bevestigd (afgelast / 0 uren, week ${fmtShort(week)})`)
      notify(`${sess.dag} ${LL[sess.type]||sess.type} bevestigd als afgelast.`,'0 uur, geen prestaties.')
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
  const TC={kids:['#edf1fd','#2b49a6'],volwassenen:['#edf1fd','#363029']}
  const sorted=curLoc?[...curLoc.sessions].sort((a,b)=>(DAY_IDX[a.dag]||0)-(DAY_IDX[b.dag]||0)):[]

  // Voortgang per locatie voor de geselecteerde week (alleen tonen, verandert niets)
  const todo=weekTodo(sched,week,refs,conf,unlocked,holidays)
  const weekDone=todo.filter(t=>t.done).length
  const ROLE_SHORT={coordinator:'coörd.',redder:'redder',onthaalmedewerker:'onthaal',toezichter:'toezicht',hulp_coordinator_np:'hulp coörd.',hulp_coordinator_p:'hulp coörd. bet.'}
  const navBtn={width:38,height:38,borderRadius:12,border:'none',background:C.white,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}
  const hdrBtn={...S.btnS,height:38,padding:'0 14px',boxSizing:'border-box'}
  const seg=(on,dark)=>({height:26,padding:'0 7px',border:'none',fontFamily:'inherit',fontSize:11.5,fontWeight:on?600:400,cursor:'pointer',background:on?(dark?C.ink:C.tint):C.white,color:on?(dark?C.white:C.ink):C.ink})
  const mini={height:28,boxSizing:'border-box',borderRadius:8,border:`1.5px solid ${C.ink}`,background:C.white,fontSize:13,color:C.ink,fontFamily:'inherit'}
  const confirmClick=sess=>{if(saving)return;setSaving(true);setTimeout(()=>setSaving(false),3000);confirmSess(sess)}

  const renderSess=sess=>{
    const date=getDayDate(week,sess.dag)
    const conf=isConf(sess.id)&&!isUnlocked(sess.id)
    const editing=isUnlocked(sess.id)
    const absCnt=sess.members.filter(m=>getAtt(sess.id,m.name,m.role,memberDefH(m,sess.duur)).aanwezig===false).length
    const vac=vacationOn(holidays,date)             // schoolvakantie → geen les, geen opvolging nodig
    const fd=vac?null:feestdagOn(holidays,date)     // losse feestdag → les loopt gewoon, enkel een melding
    const vacIdle=!!vac&&!conf&&!editing            // vakantiedag waar (nog) niets bevestigd is
    const show=!conf||!!openConf[sess.id]           // bevestigde les staat dichtgeklapt tot je 'Toon' kiest
    const myE=conf?entries.filter(e=>e._sessRef===sessRef(sess.id)):[]
    // Voorvertoning van wat Bevestigen zou aanmaken (zelfde regels als confirmSess)
    let pn=0,ph=0
    if(!conf)sess.members.forEach(m=>{const a=getAtt(sess.id,m.name,m.role,memberDefH(m,sess.duur));const h=parseFloat(a.hours||0);if(isNaN(h)||h<=0)return
      if(a.aanwezig!==false){if(inames.includes(m.name)){pn++;ph+=h}}else if(a.sub&&a.sub.trim()&&inames.includes(a.sub.trim())){pn++;ph+=h}})
    const cnt=(n,h)=>`${n} prestatie${n===1?'':'s'}, ${fmtH(h)} uur`
    const sumTxt=conf?(myE.length?cnt(myE.length,myE.reduce((t,e)=>t+e.hours,0)):'afgelast, 0 uur'):cnt(pn,ph)
    // Witte kaart op de lichtblauwe ondergrond; een bevestigde les krijgt een lichtblauwe kop,
    // een vakantiedag waar niets hoeft een stippelrand. Het woord staat er altijd bij.
    const hBg=conf?C.aqua:C.white,hFg=C.ink
    const onDark=false
    return(<article key={sess.id} data-status={conf?'bevestigd':vacIdle?'vakantie':'open'} style={{background:C.white,border:`1.5px ${vacIdle?'dashed':'solid'} ${conf?C.aqua:editing?'#ffbd59':vacIdle?C.deep:C.white}`,borderRadius:16,overflow:'hidden'}}>
      <header style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'6px 10px',padding:'9px 12px 9px 16px',background:hBg,color:hFg}}>
        {vac&&<div style={{flexBasis:'100%',fontSize:12.5,fontWeight:600}}>{vac.name}, geen les</div>}
        {fd&&<div style={{flexBasis:'100%',fontSize:12.5}}>{fd.name} (feestdag)</div>}
        <span aria-hidden="true" style={{display:'inline-block',flex:'0 0 auto',width:12,height:12,boxSizing:'border-box',borderRadius:999,background:typeDot(sess.type),border:`1.5px solid ${onDark?C.white:C.ink}`}}/>
        <h2 style={{margin:0,fontSize:15,fontWeight:600}}>{LL[sess.type]||sess.type}</h2>
        <span style={{fontSize:13}}>{sess.duur}</span>
        <span style={{fontSize:13}}>{sess.members.length} lesgever{sess.members.length===1?'':'s'}{absCnt>0?`, ${absCnt} afwezig`:''}</span>
        {editing&&<span style={{padding:'3px 10px',borderRadius:999,background:'#fff3e1',color:'#975b00',fontSize:12,fontWeight:600}}>Wijzigen bezig</span>}
        {conf&&!show?<span style={{flex:'1 1 200px',minWidth:0,fontSize:13,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{sess.members.map(m=>m.name).join(', ')}</span>:<span style={{flex:1}}/>}
        {!editMode&&sess.members.length>0&&<span style={{fontSize:13,fontWeight:600,whiteSpace:'nowrap'}}>{sumTxt}</span>}
        {conf&&<span style={{display:'inline-flex',alignItems:'center',gap:5,padding:'3px 10px',borderRadius:999,background:C.white,color:C.ink,fontSize:12,fontWeight:600,whiteSpace:'nowrap'}}><IcoCheck size={12}/>Bevestigd</span>}
        {conf&&<button onClick={()=>setOpenConf(o=>({...o,[sess.id]:!o[sess.id]}))} aria-expanded={show} style={{...S.btnSm,height:34,background:C.white}}>{show?'Verberg':'Toon'}</button>}
        {!editMode&&conf&&<button onClick={()=>handleWijzigen(sess.id)} style={{...S.btnS,height:34,padding:'0 12px',boxSizing:'border-box'}}>Wijzigen</button>}
        {!editMode&&!conf&&!editing&&sess.members.length>0&&<button onClick={()=>confirmClick(sess)} disabled={saving} title={vac?`${vac.name}: bevestigen is niet nodig. Was er toch les, dan kan je hier gewoon bevestigen.`:''} style={{...(vac?S.btnS:S.btnP),height:34,padding:'0 16px',boxSizing:'border-box',opacity:saving?0.6:1,cursor:saving?'not-allowed':'pointer'}}>{saving?'Bezig...':vac?'Toch les? Bevestigen':'Bevestigen'}</button>}
        {!editMode&&editing&&<button onClick={()=>confirmClick(sess)} disabled={saving} style={{...S.btnP,height:34,padding:'0 16px',boxSizing:'border-box',opacity:saving?0.6:1}}>Opnieuw bevestigen</button>}
        {editMode&&<div style={{display:'flex',gap:4}}><button onClick={()=>openEdit(sess)} aria-label="Sessie bewerken" style={{...S.btnSm,height:34}}>✏</button><button onClick={()=>delS(sess.id)} aria-label="Sessie verwijderen" style={{...S.btnSmK,height:34,background:'#fee2e2',color:'#dc2626'}}>×</button></div>}
      </header>
      {show&&!editMode&&sess.substitutes.length>0&&<div style={{fontSize:12.5,padding:'0 16px 6px'}}><b style={{fontWeight:600}}>Vaste vervangers:</b> {sess.substitutes.join(', ')}</div>}
      {show&&<div style={{columns:'300px 3',columnGap:24,padding:'0 14px 8px 16px'}}>
        {sess.members.map((m,i)=>{
          const defH=memberDefH(m,sess.duur)
          const a=getAtt(sess.id,m.name,m.role,defH);const present=a.aanwezig!==false
          const known=inames.includes(m.name),subBad=!!(a.sub&&!inames.includes(a.sub.trim()))
          const lockTitle='Deze les is bevestigd. Kies Wijzigen om aan te passen; daarna bevestig je opnieuw.'
          const sessLabel=`${m.name}${m.role!=='lesgever'?' ('+m.role+')':''} – ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name} (${fmtShort(date)})`
          const lesTxt=`${LL[sess.type]||sess.type}${m.role!=='lesgever'?' ('+(ROLE_SHORT[m.role]||m.role)+')':''}, ${(sess.dag||'').toLowerCase()} ${/^\d{4}-\d{2}-\d{2}$/.test(date||'')?+date.slice(8)+' '+MNL[+date.slice(5,7)-1].toLowerCase():''}, ${curLoc.name}`.replace(' ,',',')
          const askAw=(kind,e)=>setAw({kind,week,loc,sessId:sess.id,name:m.name,role:m.role,defH,label:sessLabel,les:lesTxt,el:e&&e.currentTarget})
          return(<div key={i} style={{breakInside:'avoid',borderTop:`1px solid ${C.line}`,padding:'3px 0'}}>
            <div style={{display:'flex',alignItems:'center',gap:8,minHeight:30}}>
              <div title={known?m.name:'Deze naam staat niet in Lesgevers: er worden geen uren voor aangemaakt'} style={{flex:1,minWidth:0,fontSize:14,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}><span style={{fontWeight:600}}>{m.name}</span>{m.role!=='lesgever'&&<span style={{fontSize:12.5}}> {ROLE_SHORT[m.role]||m.role}</span>}{!known&&<span style={{fontSize:12,fontWeight:600,color:'#991b1b'}}> niet in Lesgevers</span>}</div>
              <input type="number" step="0.25" min="0" max="12" aria-label={`Uren ${m.name}`} value={a.hours} disabled={conf} title={conf?lockTitle:(m.defHours?`Persoonlijke standaard: ${defH}u (aanpassen via Planning bewerken)`:'Uren')} onWheel={e=>e.target.blur()} onChange={e=>setMA(sess.id,m.name,m.role,defH,{hours:e.target.value})} onBlur={e=>{const h=parseFloat(e.target.value);if(!isNaN(h)&&h!==defH)onLog('uren_aangepast',`Uren voor ${m.name} aangepast naar ${h}u op ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name}`)}} style={{...mini,width:42,textAlign:'center',padding:0,background:conf?C.tint:C.white,opacity:conf?0.7:1,cursor:conf?'not-allowed':'auto'}}/>
              <div role="group" aria-label={`Aanwezigheid ${m.name}`} title={conf?lockTitle:''} style={{display:'flex',borderRadius:999,border:`1.5px solid ${C.ink}`,overflow:'hidden',flex:'0 0 auto',opacity:conf?0.7:1}}>
                <button aria-pressed={present} disabled={conf} onClick={e=>{if(!present)askAw('aanwezig',e)}} style={{...seg(present,false),cursor:conf?'not-allowed':'pointer'}}>Aanwezig</button>
                <button aria-pressed={!present} disabled={conf} onClick={e=>{if(present)askAw('afwezig',e)}} style={{...seg(!present,true),cursor:conf?'not-allowed':'pointer'}}>Afwezig</button>
              </div>
            </div>
            {!present&&<div style={{display:'flex',gap:6,padding:'2px 0 4px'}}>
              <input list={`sl-${sess.id}-${i}`} aria-label={`Vervanger voor ${m.name}`} placeholder="Vervanger" value={a.sub} disabled={conf} title={conf?lockTitle:subBad?'Deze naam staat niet in Lesgevers: er kunnen geen uren voor aangemaakt worden':''} onChange={e=>setMA(sess.id,m.name,m.role,defH,{sub:e.target.value})} onBlur={e=>{if(e.target.value.trim())onLog('vervanger_ingevuld',`Vervanger '${e.target.value.trim()}' ingevuld voor ${m.name}${m.role!=='lesgever'?' ('+m.role+')':''} op ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name} (${fmtShort(date)})`)}} style={{...mini,flex:'1 1 45%',minWidth:0,padding:'0 9px',borderColor:subBad?'#dc2626':C.ink,color:subBad?'#991b1b':C.ink,opacity:conf?0.7:1,cursor:conf?'not-allowed':'auto'}}/>
              <datalist id={`sl-${sess.id}-${i}`}>{sess.substitutes.map(x=><option key={x} value={x}/>)}{inames.map(n=><option key={n} value={n}/>)}</datalist>
              <input aria-label={`Notitie bij vervanging van ${m.name}`} placeholder="Notitie voor vervanger (optioneel)" value={a.note} disabled={conf} title={conf?lockTitle:''} onChange={e=>setMA(sess.id,m.name,m.role,defH,{note:e.target.value})} onBlur={e=>{if(e.target.value.trim())onLog('notitie_vervanging',`Notitie toegevoegd voor ${m.name} op ${sess.dag} ${LL[sess.type]||sess.type} @ ${curLoc.name}: "${e.target.value.trim()}"`)}} style={{...mini,flex:'1 1 55%',minWidth:0,padding:'0 9px',opacity:conf?0.7:1,cursor:conf?'not-allowed':'auto'}}/>
            </div>}
          </div>)
        })}
      </div>}
    </article>)
  }
  const dayGroups=[];sorted.forEach(x=>{const g=dayGroups.find(d=>d.dag===x.dag);if(g)g.list.push(x);else dayGroups.push({dag:x.dag,list:[x]})})
  const today=todayBE()

  return(<div>
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:12,marginBottom:12,flexWrap:'wrap'}}>
      <div style={{display:'flex',alignItems:'baseline',flexWrap:'wrap',gap:'2px 14px'}}><h1 style={{margin:0,fontSize:26,lineHeight:1.15,fontWeight:600,color:C.deep}}>Overzicht lessen</h1><span style={{fontSize:14}}>{todo.length?<><b style={{fontWeight:600}}>{weekDone} van {todo.length}</b> lessen bevestigd</>:'Geen lessen te bevestigen'}</span></div>
      <div style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
        <button aria-label="Vorige week" onClick={()=>setWeek(getMon(addDays(week,-7)))} style={navBtn}><IcoChev dir="left" size={16}/></button>
        <div style={{padding:'0 14px',height:38,display:'flex',alignItems:'center',borderRadius:12,background:C.white,fontWeight:600,fontSize:14}}>Week {fmtShort(week)} – {fmtShort(weekEnd)} {weekEnd.slice(0,4)}</div>
        <button aria-label="Volgende week" onClick={()=>setWeek(getMon(addDays(week,7)))} style={navBtn}><IcoChev size={16}/></button>
        <button onClick={()=>setWeek(thisMonday)} aria-pressed={week===thisMonday} style={{...hdrBtn,background:week===thisMonday?C.deep:C.white,color:week===thisMonday?C.white:C.deep}}>Deze week</button>
        <button onClick={()=>setEditMode(!editMode)} aria-pressed={editMode} style={{...hdrBtn,background:editMode?'#fff3e1':C.white,borderColor:editMode?'#975b00':C.deep,color:editMode?'#975b00':C.deep}}>{editMode?'Klaar met bewerken':'Planning bewerken'}</button>
        {editMode&&<button onClick={openHolidays} title="Schoolvakanties en feestdagen beheren" style={hdrBtn}>Vakanties</button>}
        {editMode&&<button onClick={openNew} style={{...S.btnP,height:38,padding:'0 14px',boxSizing:'border-box'}}>+ Sessie</button>}
      </div>
    </div>
    <div role="group" aria-label="Locaties" style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:6,marginBottom:14}}>
      {weekLocs.map(l=>{
        const t=todo.filter(x=>x.locId===l.locId),d=t.filter(x=>x.done).length,sel=loc===l.locId,rest=t.length-d
        return(<button key={l.locId} onClick={()=>setLoc(l.locId)} aria-pressed={sel} title={`${l.name}${l.stad?' ('+l.stad+')':''}: ${t.length?`${d} van ${t.length} lessen bevestigd`:'geen lessen te bevestigen'}`} style={{height:34,padding:'0 12px',borderRadius:10,border:'none',cursor:'pointer',fontFamily:'inherit',fontSize:13.5,fontWeight:sel||rest>0?600:400,background:sel?C.deep:C.white,color:sel?C.white:C.ink}}>{l.name}<span style={{marginLeft:6}}>{t.length?`${d}/${t.length}`:'–'}</span>{editMode&&sel&&<span onClick={e=>{e.stopPropagation();renameLoc()}} title="Naam/stad van deze locatie wijzigen (geldig vanaf deze week)" style={{marginLeft:7,cursor:'pointer',fontSize:12}}>✏</span>}</button>)
      })}
      {editMode&&<button onClick={addLocation} title="Nieuwe locatie toevoegen (geldig vanaf deze week)" style={{height:34,padding:'0 12px',borderRadius:10,border:`1.5px dashed ${C.deep}`,cursor:'pointer',fontSize:13.5,fontWeight:600,fontFamily:'inherit',background:C.white,color:C.deep}}>+ Locatie</button>}
    </div>
    {weekVacs.map(v=><div key={v.id} role="status" style={{background:C.white,borderRadius:16,padding:'9px 14px',marginBottom:12,fontSize:13,display:'flex',gap:8,alignItems:'baseline',flexWrap:'wrap'}}>
      <b style={{fontSize:14,fontWeight:600,color:C.deep}}>{v.name}</b>
      <span>{fmtRange(v)}: geen zwemlessen</span>
      <span>Uren ingeven of bevestigen is voor deze dagen niet nodig, maar blijft mogelijk als er toch les was.</span>
    </div>)}
    {aw&&(()=>{
      const cur=getAtt(aw.sessId,aw.name,aw.role,aw.defH),af=aw.kind==='afwezig'
      const hasSub=!af&&cur.sub&&cur.sub.trim(),hasNote=!af&&cur.note&&cur.note.trim()
      return(<div className="app-scrim" onMouseDown={e=>{if(e.target===e.currentTarget)closeAw()}} style={{position:'fixed',inset:0,background:'rgba(54,48,41,0.55)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:999,padding:16}}>
        <div className="app-venster" role="dialog" aria-modal="true" aria-labelledby="aw-titel" aria-describedby="aw-tekst" style={{width:430,maxWidth:'100%',boxSizing:'border-box',background:C.white,borderRadius:16,padding:'22px 24px 20px'}}>
          <h2 id="aw-titel" style={{margin:0,fontSize:20,lineHeight:1.25,fontWeight:600,color:C.deep}}>{aw.name} {af?'afwezig zetten?':'terug aanwezig zetten?'}</h2>
          <p style={{margin:'4px 0 0',fontSize:14}}>{aw.les}</p>
          <p id="aw-tekst" style={{margin:'14px 0 0',fontSize:14.5,lineHeight:1.5}}>{af?`${aw.name} krijgt dan geen uren voor deze les.`:`${aw.name} krijgt opnieuw ${fmtH(aw.defH)} uur voor deze les.`}</p>
          {(hasSub||hasNote)&&<p data-wis="1" style={{margin:'12px 0 0',padding:'10px 14px',borderRadius:12,background:'#fff3e1',fontSize:14,lineHeight:1.45}}>{hasSub?<>Vervanger <b style={{fontWeight:600}}>{cur.sub.trim()}</b>{hasNote?' en de notitie worden gewist.':' wordt gewist.'}</>:'De notitie wordt gewist.'}</p>}
          <div className="app-venster-knoppen" style={{display:'flex',justifyContent:'flex-end',gap:8,marginTop:18}}>
            <button autoFocus onClick={closeAw} style={{...S.btnS,height:42,boxSizing:'border-box',padding:'0 18px',fontSize:14.5}}>Niets wijzigen</button>
            <button onClick={doAw} style={{...S.btnP,height:42,boxSizing:'border-box',padding:'0 20px',fontSize:14.5}}>{af?'Afwezig zetten':'Aanwezig zetten'}</button>
          </div>
        </div>
      </div>)
    })()}
    {toast&&<div aria-live="polite" data-toast="1" style={{display:'flex',alignItems:'center',gap:10,padding:'6px 8px 6px 16px',borderRadius:16,background:C.aqua,marginBottom:12,fontSize:14}}>
      <IcoCheck size={18}/>
      <span style={{flex:1}}><b style={{fontWeight:600}}>{toast.t}</b> {toast.s}</span>
      <button onClick={()=>setToast(null)} style={{height:32,padding:'0 12px',borderRadius:10,border:`1.5px solid ${C.ink}`,background:'transparent',color:C.ink,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Sluiten</button>
    </div>}
    {curLoc&&dayGroups.length===0&&<p style={{fontSize:13.5,padding:'14px 0'}}>Geen lessen op deze locatie in deze week.{editMode?' Voeg er een toe met + Sessie.':''}</p>}
    {curLoc&&dayGroups.map(g=>{
      const okDay=g.dag in DAY_IDX,date=getDayDate(week,g.dag)
      return(<section key={g.dag||'geen-dag'} style={{marginBottom:16}}>
        <div data-dag="1" style={{margin:'0 0 6px',fontSize:14,fontWeight:600,color:C.ink}}>{g.dag||'Geen dag'} <span style={{fontWeight:400}}>{okDay?fmtShort(date):'ongeldige dag'}{okDay&&date===today?', vandaag':''}</span></div>
        <div style={{display:'flex',flexDirection:'column',gap:8}}>{g.list.map(renderSess)}</div>
      </section>)
    })}
    {hf&&(()=>{
      const today=todayBE()
      const isPast=h=>!h._new&&h.to&&h.to<today
      const nPast=hf.filter(isPast).length
      const rows=hf.filter(h=>hfPast||!isPast(h))
      const di={...S.inp,padding:'5px 7px',fontSize:12.5}
      return(<div style={{position:'fixed',inset:0,background:'rgba(10,20,35,0.72)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:999,padding:20}}>
        <div style={{background:'#fff',borderRadius:14,padding:24,width:'100%',maxWidth:660,maxHeight:'88vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,0.25)'}}>
          <h3 style={{fontSize:16,fontWeight:700,margin:'0 0 6px'}}>🏖 Schoolvakanties en feestdagen</h3>
          <p style={{fontSize:12,color:'#363029',margin:'0 0 14px',lineHeight:1.5}}><b>Schoolvakantie</b>: geen zwemlessen. Boven de week staat een banner en er is geen opvolging nodig; bevestigen blijft mogelijk. <b>Feestdag</b>: de les loopt gewoon door, met een kleine melding op de lesdag. Deze lijst verandert niets aan prestaties, uren of de planning.</p>
          {nPast>0&&<button onClick={()=>setHfPast(!hfPast)} style={{...S.btnSm,fontSize:11,marginBottom:10}}>{hfPast?'Afgelopen periodes verbergen':`Toon ook ${nPast} afgelopen periode${nPast===1?'':'s'}`}</button>}
          {rows.length===0&&<p style={{fontSize:13,color:'#363029',margin:'8px 0 12px'}}>Geen periodes. Voeg er hieronder een toe.</p>}
          {rows.map(h=><div key={h.id} style={{display:'flex',gap:6,marginBottom:6,alignItems:'center',flexWrap:'wrap',opacity:isPast(h)?0.6:1}}>
            <select value={h.type} onChange={e=>hfSet(h.id,e.target.value==='feestdag'?{type:'feestdag',to:h.from}:{type:'vakantie'})} style={{...di,width:128}}><option value="vakantie">Schoolvakantie</option><option value="feestdag">Feestdag</option></select>
            <input value={h.name} placeholder="Naam (bv. Krokusvakantie)" onChange={e=>hfSet(h.id,{name:e.target.value})} style={{...di,flex:1,minWidth:150}}/>
            <input type="date" aria-label="Van" value={h.from} onChange={e=>hfSet(h.id,h.type==='feestdag'||!h.to?{from:e.target.value,to:e.target.value}:{from:e.target.value})} style={di}/>
            {h.type==='vakantie'&&<><span style={{fontSize:12,color:'#363029'}}>t.e.m.</span><input type="date" aria-label="Tot en met" value={h.to} min={h.from||undefined} onChange={e=>hfSet(h.id,{to:e.target.value})} style={di}/></>}
            <button onClick={()=>hfDel(h.id)} title="Deze periode verwijderen" style={{...S.btnSmK,background:'#fee2e2',color:'#dc2626'}}>×</button>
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
          <div><label style={S.lbl}>Dag</label><select value={sf.dag} onChange={e=>setSf(f=>({...f,dag:e.target.value}))} style={{...S.inp,width:'100%',borderColor:sf.dag?'#e6e1d6':'#dc2626'}}><option value="" disabled>— kies dag —</option>{Object.keys(DAY_IDX).map(d=><option key={d}>{d}</option>)}</select></div>
          <div><label style={S.lbl}>Type</label><select value={sf.type} onChange={e=>setSf(f=>({...f,type:e.target.value}))} style={{...S.inp,width:'100%'}}>{['kids','volwassenen'].map(t=><option key={t} value={t}>{LL[t]}</option>)}</select></div>
          <div><label style={S.lbl}>Duur</label><input value={sf.duur} onChange={e=>setSf(f=>({...f,duur:e.target.value}))} style={{...S.inp,width:'100%',boxSizing:'border-box',borderColor:readDuur(sf.duur)===null?'#dc2626':'#e6e1d6'}} placeholder="2u" aria-describedby="duur-uitleg"/><div id="duur-uitleg" style={{fontSize:11,marginTop:3,color:readDuur(sf.duur)===null?'#b91c1c':'#363029'}}>{readDuur(sf.duur)===null?'Niet leesbaar. Bv. 2u, 1u30, 1,5u of 90min':`= ${fmtH(readDuur(sf.duur))} uur`}</div></div>
        </div>
        <label style={{...S.lbl,marginBottom:7}}>Lesgevers</label>
        {sf.members.length>0&&<div style={{fontSize:10.5,color:'#363029',marginBottom:4}}>Uren-kolom = structureel standaarduur per persoon (leeg = sessieduur, {fmtH(parseDuur(sf.duur))}u) — geldt vanaf deze week en voor de toekomst</div>}
        {sf.members.map((m,i)=><div key={i} style={{display:'flex',gap:7,marginBottom:5,alignItems:'center'}}><span style={{flex:1,fontSize:13}}>{m.name}</span><input type="number" step="0.25" min="0.25" max="12" placeholder={parseDuur(sf.duur).toString()} value={m.defHours??''} onWheel={e=>e.target.blur()} onChange={e=>setDH(i,e.target.value)} title="Structureel standaarduur voor deze persoon. Leeg laten = sessieduur. Geldt vanaf de geselecteerde week en voor alle toekomstige weken." style={{...S.inp,width:54,textAlign:'center',padding:'4px 5px',background:(m.defHours!==undefined&&m.defHours!=='')?'#edf1fd':'#fff',borderColor:(m.defHours!==undefined&&m.defHours!=='')?'#809cf0':'#e6e1d6'}}/><span style={{fontSize:11,color:'#363029'}}>u</span><select value={m.role} onChange={e=>setR(i,e.target.value)} style={{...S.inp,width:'auto'}}>{ROLES.map(r=><option key={r}>{r}</option>)}</select><button onClick={()=>delM(i)} style={{...S.btnSmK,background:'#fee2e2',color:'#dc2626'}}>×</button></div>)}
        <div style={{display:'flex',gap:7,marginBottom:13,marginTop:7}}><input list="il" value={nm} onChange={e=>setNm(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')addM()}} placeholder="Lesgever toevoegen..." style={{...S.inp,flex:1}}/><datalist id="il">{inames.map(n=><option key={n} value={n}/>)}</datalist><button onClick={addM} style={S.btnP}>+</button></div>
        <label style={{...S.lbl,marginBottom:7}}>Vervangers</label>
        <div style={{display:'flex',flexWrap:'wrap',gap:5,marginBottom:7}}>{sf.substitutes.map((s,i)=><span key={i} style={{display:'flex',alignItems:'center',gap:3,padding:'3px 9px',borderRadius:20,fontSize:12,background:'#fff3e1',color:'#975b00',border:'1px dashed #ffbd59'}}>{s}<button onClick={()=>delSb(i)} style={{background:'none',border:'none',cursor:'pointer',color:'#975b00',fontSize:12,padding:0,marginLeft:2}}>×</button></span>)}</div>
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
      {pre!==null&&<div style={{background:'#edf1fd',border:'1px solid #b5f0f0',borderRadius:8,padding:'7px 12px',marginBottom:10,fontSize:13,color:'#2b49a6'}}><b>{euro(pre)}</b> · €{gi(f.instId)?.rates[f.lt]}/u × {f.hours}u</div>}
      <button onClick={add} style={{...S.btnP,background:ok?'#2b49a6':'#2b49a6',minWidth:120}}>{ok?'✓ Toegevoegd!':'+ Toevoegen'}</button>
    </div>
    <div style={S.card}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
        <span style={{fontWeight:600,fontSize:14}}>{rows.length} invoer · <span style={{color:'#2b49a6'}}>{euro(tot)}</span></span>
        <input type="month" value={fm} onChange={e=>setFm(e.target.value)} style={{...S.inp,padding:'6px 10px'}}/>
      </div>
      {rows.length===0?<p style={{textAlign:'center',color:'#363029',padding:'20px 0',fontSize:13}}>Geen uren.</p>:
        <div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
          <thead><tr style={{borderBottom:'2px solid #edf1fd'}}>{['Datum','Lesgever','Locatie','Type','Uren','Bedrag','Notitie',''].map(h=><th key={h} style={S.th}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((e,i)=>{const ins=gi(e.instId);return(<tr key={e.id} style={{borderBottom:'1px solid #ffffff',background:i%2?'#ffffff':'#fff'}}>
            <td style={S.td}>{e.date}</td><td style={{...S.td,fontWeight:500}}>{ins?ins.name:'?'}</td><td style={S.td}>{e.loc}</td><td style={S.td}>{LL[e.lt]||e.lt}</td>
            <td style={{...S.td,fontWeight:600}}>{e.hours}u</td><td style={{...S.td,fontWeight:600,color:'#2b49a6'}}>{euro(amt(e))}</td>
            <td style={{...S.td,color:'#363029',maxWidth:120,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{e.note||'—'}</td>
            <td style={S.td}>{del===e.id?<span style={{display:'flex',gap:4}}><button onClick={()=>{onLog('uren_verwijderd',`${e.hours}u ${LL[e.lt]||e.lt} verwijderd voor ${gi(e.instId)?.name||'?'} @ ${e.loc} (${e.date})`);onSave(entries.filter(x=>x.id!==e.id));setDel(null)}} style={{...S.btnSmK,background:'#fee2e2',color:'#dc2626'}}>Ja</button><button onClick={()=>setDel(null)} style={S.btnSm}>Nee</button></span>:<button onClick={()=>setDel(e.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#363029',fontSize:17,padding:'0 4px'}}>×</button>}</td>
          </tr>)})}
          </tbody>
        </table></div>
      }
    </div>
  </div>)
}

// ─── MAANDOVERZICHT ───────────────────────────────────────────────────────────
function Maand({inst,entries,paid,sched,att,conf,unlocked,holidays,onGoto,onSavePaid,onRefresh,onApplied,onLog}){
  const _tb=todayBE();const[mo,setMo]=useSticky('m_mo',+_tb.slice(5,7)-1,v=>Number.isInteger(v)&&v>=0&&v<=11);const[yr,setYr]=useSticky('m_yr',+_tb.slice(0,4),v=>Number.isInteger(v)&&v>=2025&&v<=2100);const[expanded,setExpanded]=useState({})
  const[filter,setFilter]=useState('all')
  // Venster in de app voor de samenvatting van Herbereken (in plaats van een browsermelding).
  // askHerb geeft een belofte terug die waar wordt bij 'bijwerken' en onwaar bij 'niets wijzigen'.
  const[dlg,setDlg]=useState(null)
  const askHerb=spec=>new Promise(res=>setDlg({...spec,res}))
  const closeDlg=ok=>{const d=dlg;setDlg(null);if(d)d.res(ok)}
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
      const[feR,fs]=await Promise.all([dbGetRow('sw_ent'),dbGet('sw_sched')])
      const fe=feR.value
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
      const wr=await _writeIfSame('sw_ent',finalEnt,feR.ts)
      if(!wr.ok)throw new Error('intussen heeft iemand anders prestaties gewijzigd. Er is niets overschreven: start de controle opnieuw.')
      _setKnown('sw_ent',finalEnt,wr.ts)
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
      const[fi,feR,fs,fa,fcR]=await Promise.all([dbGet('sw_inst'),dbGetRow('sw_ent'),dbGet('sw_sched'),dbGet('sw_att'),dbGetRow('sw_conf')])
      const fe=feR.value,fc=fcR.value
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
      if(!(await askHerb({msg,changed:changedRefs.length,total:Object.keys(newByRef).length,diffs,warnings,orphans:orphanSess.size})))return

      _recordSelf('sw_ent',finalEnt)
      _recordSelf('sw_conf',finalConf)
      // Schrijven lukt alleen als de database nog exact is wat we daarnet lazen (ook na lang wachten in het venster).
      const w1=await _writeIfSame('sw_ent',finalEnt,feR.ts)
      if(!w1.ok)throw new Error('intussen heeft iemand anders prestaties gewijzigd. Er is niets overschreven: start Herbereken opnieuw.')
      _setKnown('sw_ent',finalEnt,w1.ts)
      wrote=true
      onApplied({entries:finalEnt})
      const w2=await _writeIfSame('sw_conf',finalConf,fcR.ts)
      if(!w2.ok)throw new Error('intussen heeft iemand anders een les bevestigd of afgelast. De prestaties zijn bijgewerkt, de lijst van afgelaste lessen niet: start Herbereken opnieuw.')
      _setKnown('sw_conf',finalConf,w2.ts)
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
  // ── Weergave: één compacte lijst, per persoon open te klappen ──
  const today=todayBE()
  const refs=useMemo(()=>refSetOf(entries),[entries])
  const people=inst.filter(i=>sum[i.id]).sort((a,b)=>a.name.localeCompare(b.name)).map(i=>{
    const my=me.filter(e=>e.instId===i.id).sort((a,b)=>a.date.localeCompare(b.date))
    return{i,s:sum[i.id],my,n:my.length,h:r2(my.reduce((t,e)=>t+(parseFloat(e.hours)||0),0)),tot:r2(Object.values(sum[i.id]).reduce((a,t)=>a+(t?.a||0),0))}
  })
  const FILTERS=[['all','Iedereen',()=>true],['zelf','Zelfstandigen',p=>p.i.status==='zelfstandige'],['vrij','Vrijwilligers',p=>p.i.status==='vrijwilliger'],['due','Nog te betalen',p=>!isPaid(p.i.id)]]
  const shown=people.filter((FILTERS.find(f=>f[0]===filter)||FILTERS[0])[2])
  // Lessen van deze maand (tot en met vandaag) die nog niet bevestigd zijn. Alleen tonen, verandert niets.
  const openLes=useMemo(()=>{
    const out=[];let wk=getMon(`${ms}-01`);const end=`${ms}-31`
    while(wk<=end){weekTodo(sched,wk,refs,conf,unlocked,holidays).forEach(t=>{if(!t.done&&t.date.startsWith(ms)&&t.date<=today)out.push({...t,week:wk})});wk=addDays(wk,7)}
    return out.sort((x,y)=>x.date.localeCompare(y.date))
  },[sched,refs,conf,unlocked,holidays,ms,today])
  const futureN=me.filter(e=>e.date>today).length
  const DSH=['zo','ma','di','wo','do','vr','za']
  const dayOf=ds=>DSH[_pd(ds).getUTCDay()]
  const thS={...S.th,padding:'8px 14px'}
  const thR={...thS,textAlign:'right'}
  const linkBtn={background:'none',border:'none',padding:0,cursor:'pointer',fontFamily:'inherit',fontSize:'inherit',fontWeight:600,color:C.deep,textDecoration:'underline'}
  const tbl={width:'100%',borderCollapse:'separate',borderSpacing:0,fontVariantNumeric:'tabular-nums'}
  return(<div>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,marginBottom:12,flexWrap:'wrap'}}>
      <h1 style={{margin:0,fontSize:26,lineHeight:1.15,fontWeight:600,color:C.deep}}>Maandoverzicht</h1>
      <div style={{display:'flex',gap:6,alignItems:'center',flexWrap:'wrap'}}>
        <select aria-label="Maand" value={mo} onChange={e=>setMo(+e.target.value)} style={{...S.inp,height:38,padding:'0 10px',fontWeight:600}}>{MNL.map((m,i)=><option key={i} value={i}>{m}</option>)}</select>
        <select aria-label="Jaar" value={yr} onChange={e=>setYr(+e.target.value)} style={{...S.inp,height:38,width:86,padding:'0 10px',fontWeight:600}}>{yearOpts().map(y=><option key={y}>{y}</option>)}</select>
        <button onClick={handleDatumcontrole} disabled={busy} title="Controleert of alle sessie-prestaties van deze maand kloppen met de planning van hun week (spoort spookprestaties en verkeerde datums op)." style={{...S.btnS,height:38,padding:'0 14px',boxSizing:'border-box',opacity:busy?0.6:1,cursor:busy?'not-allowed':'pointer'}}>Datumcontrole</button>
        <button onClick={handleHerbereken} disabled={busy} title="Herberekent alle bevestigde sessies van deze maand uit de actuele aanwezigheidsdata. Manuele invoer blijft behouden." style={{...S.btnS,height:38,padding:'0 14px',boxSizing:'border-box',minWidth:118,opacity:busy?0.6:1,cursor:busy?'not-allowed':'pointer'}}>{busy?'Bezig...':herberekend?'Bijgewerkt':'Herbereken'}</button>
        <button onClick={exportXL} style={{...S.btnP,height:38,padding:'0 16px',boxSizing:'border-box'}}>Excel downloaden</button>
      </div>
    </div>
    {me.length===0?<div style={{...S.card,textAlign:'center',padding:'40px 0'}}><p style={{color:C.ink,fontWeight:600,margin:0}}>Geen uren voor {MNL[mo]} {yr}</p></div>
    :<div>
      <div role="status" style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'8px 12px',padding:'8px 14px',borderRadius:16,background:C.white,marginBottom:12,fontSize:13.5}}>
        {openLes.length>0?<>
          <PillTodo>Actie nodig</PillTodo>
          <span><b style={{fontWeight:600}}>{openLes.length} {openLes.length===1?'les':'lessen'} niet bevestigd:</b> {openLes.slice(0,3).map(o=>`${o.locName} ${dayOf(o.date)} ${fmtShort(o.date)}`).join(', ')}{openLes.length>3?` en ${openLes.length-3} andere`:''}</span>
          {onGoto&&<button onClick={()=>onGoto({week:openLes[0].week,loc:openLes[0].locId})} style={linkBtn}>Bekijk</button>}
        </>:<><PillOk>In orde</PillOk><span>Alle lessen van deze maand tot en met vandaag zijn bevestigd</span></>}
        <span style={{flex:1}}/>
        {futureN>0&&<><PillTodo>Let op</PillTodo><span>{futureN} {futureN===1?'prestatie staat':'prestaties staan'} op een datum in de toekomst</span></>}
      </div>
      <div role="group" aria-label="Filter" style={{display:'flex',flexWrap:'wrap',gap:6,marginBottom:10}}>
        {FILTERS.map(([k,label,test])=><button key={k} aria-pressed={filter===k} onClick={()=>setFilter(k)} style={{height:34,padding:'0 14px',borderRadius:999,border:`1.5px solid ${C.deep}`,background:filter===k?C.deep:C.white,color:filter===k?C.white:C.deep,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{label}, {people.filter(test).length}</button>)}
      </div>
      <div style={{overflowX:'auto'}}><div style={{minWidth:760,background:C.white,borderRadius:16,overflow:'hidden'}}>
      <table style={{...tbl,fontSize:14}}>
        <thead><tr>
          <th scope="col" style={{...thS,width:'30%',paddingLeft:32}}>Naam</th>
          <th scope="col" style={{...thS,width:'16%'}}>Statuut</th>
          <th scope="col" style={{...thR,width:'12%'}}>Lesmomenten</th>
          <th scope="col" style={{...thR,width:'10%'}}>Uren</th>
          <th scope="col" style={{...thR,width:'16%'}}>Bedrag</th>
          <th scope="col" style={{...thS,width:'16%',paddingLeft:28}}>Betaling</th>
        </tr></thead>
        <tbody>{shown.length===0&&<tr><td colSpan={6} style={{padding:'14px',color:C.ink,borderTop:`1px solid ${C.line}`}}>Niemand in deze selectie.</td></tr>}
        {shown.map(p=>{
          const open=!!expanded[p.i.id],paidNow=isPaid(p.i.id)
          const bt={borderTop:`1px solid ${C.line}`,background:open?C.tint:C.white}
          const types=Object.keys(p.s).filter(t=>p.s[t]?.h)
          const nLoc=new Set(p.my.map(e=>e.loc)).size
          return(<React.Fragment key={p.i.id}>
            <tr>
              <th scope="row" style={{...bt,textAlign:'left',padding:'2px 14px 2px 6px',fontWeight:500}}>
                <button aria-expanded={open} onClick={()=>setExpanded(prev=>({...prev,[p.i.id]:!prev[p.i.id]}))} title={open?'Lesmomenten verbergen':'Lesmomenten tonen'} style={{display:'flex',alignItems:'center',gap:6,width:'100%',minHeight:32,padding:'0 6px',border:'none',borderRadius:8,background:'transparent',color:C.ink,fontSize:14,fontWeight:600,textAlign:'left',cursor:'pointer',fontFamily:'inherit'}}><IcoChev dir={open?'down':'right'}/><span>{p.i.name}</span></button>
              </th>
              <td style={{...bt,padding:'2px 14px',color:C.ink}}>{p.i.status==='zelfstandige'?'Zelfstandige':p.i.status==='vrijwilliger'?'Vrijwilliger':(p.i.status||'')}</td>
              <td style={{...bt,padding:'2px 14px',textAlign:'right'}}>{p.n}</td>
              <td style={{...bt,padding:'2px 14px',textAlign:'right'}}>{fmtH(p.h)}</td>
              <td style={{...bt,padding:'2px 14px',textAlign:'right',fontWeight:600,whiteSpace:'nowrap'}}>{euro(p.tot)}</td>
              <td style={{...bt,padding:'2px 14px 2px 28px'}}><button aria-pressed={paidNow} onClick={()=>togPaid(p.i.id)} title={paidNow?'Klik om terug op te betalen te zetten':'Klik om als betaald te markeren'} style={{height:26,padding:'0 10px',borderRadius:999,border:`1.5px solid ${paidNow?C.aqua:C.deep}`,background:paidNow?C.aqua:C.white,color:paidNow?C.ink:C.deep,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>{paidNow?'Betaald':'Te betalen'}</button></td>
            </tr>
            {open&&<tr><td colSpan={6} style={{background:C.tint,padding:'2px 14px 12px 34px'}}>
              <div style={{background:C.white,borderRadius:12,padding:'8px 12px 6px'}}>
                <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'4px 18px',fontSize:13,padding:'2px 0 6px'}}>
                  {types.map(t=><span key={t} style={{display:'inline-flex',alignItems:'center',gap:6,whiteSpace:'nowrap'}}><Dot type={t} size={10}/><b style={{fontWeight:600}}>{LL[t]||t}</b> {fmtH(p.s[t].h)} u × € {String(parseFloat(p.i.rates?.[t])||0).replace('.',',')} = {euro(p.s[t].a)}</span>)}
                  <span style={{flex:1}}/>
                  <span style={{color:C.ink}}>{p.n} {p.n===1?'lesmoment':'lesmomenten'} op {nLoc} {nLoc===1?'locatie':'locaties'}</span>
                </div>
                {/* lesmomenten: vanaf 9 in twee kolommen naast elkaar; een notitie staat onder de locatie */}
                <div style={{display:'flex',flexWrap:'wrap',alignItems:'flex-start',gap:'0 36px'}}>
                {(p.my.length>8?[p.my.slice(0,Math.ceil(p.my.length/2)),p.my.slice(Math.ceil(p.my.length/2))]:[p.my]).map((part,pi)=><div key={pi} style={{flex:'1 1 380px',minWidth:0}}>
                <table style={{...tbl,fontSize:13}}>
                  <thead><tr>{[['Datum','left'],['Locatie','left'],['Lestype','left'],['Uren','right'],['Bedrag','right']].map(([h,al])=><th key={h} scope="col" style={{textAlign:al,padding:h==='Bedrag'?'4px 0':'4px 8px 4px 0',fontSize:12,fontWeight:600,color:C.ink,borderBottom:`1px solid ${C.line}`}}>{h}</th>)}</tr></thead>
                  <tbody>{part.map(e=>{const nt=e.note||(e._sessRef?'':'Manueel ingevoerd');return(<tr key={e.id}>
                    <th scope="row" style={{textAlign:'left',verticalAlign:'top',padding:'3px 8px 3px 0',fontWeight:500,whiteSpace:'nowrap',borderBottom:`1px solid ${C.tint}`}}>{dayOf(e.date)} {fmtShort(e.date)}</th>
                    <td style={{verticalAlign:'top',padding:'3px 8px 3px 0',borderBottom:`1px solid ${C.tint}`}}>{e.loc}{nt&&<span style={{display:'block',fontSize:12.5}}>{nt}</span>}</td>
                    <td style={{verticalAlign:'top',padding:'3px 8px 3px 0',borderBottom:`1px solid ${C.tint}`}}><span style={{display:'inline-flex',alignItems:'center',gap:6,whiteSpace:'nowrap'}}><Dot type={e.lt} size={9}/>{LL[e.lt]||e.lt}</span></td>
                    <td style={{verticalAlign:'top',padding:'3px 8px 3px 0',textAlign:'right',borderBottom:`1px solid ${C.tint}`}}>{fmtH(e.hours)}</td>
                    <td style={{verticalAlign:'top',padding:'3px 0',textAlign:'right',whiteSpace:'nowrap',borderBottom:`1px solid ${C.tint}`}}>{euro(amtOf(p.i.rates?.[e.lt],e.hours))}</td>
                  </tr>)})}</tbody>
                </table>
                </div>)}
                </div>
              </div>
            </td></tr>}
          </React.Fragment>)
        })}</tbody>
        <tfoot><tr>
          <th scope="row" style={{textAlign:'left',padding:'9px 14px 9px 32px',fontWeight:600,borderTop:`1.5px solid ${C.line}`}}>Totaal {MNL[mo].toLowerCase()}</th>
          <td style={{padding:'9px 14px',color:C.ink,borderTop:`1.5px solid ${C.line}`}}>{shown.length} {shown.length===1?'lesgever':'lesgevers'}</td>
          <td style={{padding:'9px 14px',textAlign:'right',fontWeight:600,borderTop:`1.5px solid ${C.line}`}}>{shown.reduce((t,p)=>t+p.n,0)}</td>
          <td style={{padding:'9px 14px',textAlign:'right',fontWeight:600,borderTop:`1.5px solid ${C.line}`}}>{fmtH(shown.reduce((t,p)=>t+p.h,0))}</td>
          <td style={{padding:'9px 14px',textAlign:'right',fontWeight:600,whiteSpace:'nowrap',borderTop:`1.5px solid ${C.line}`}}>{euro(r2(shown.reduce((t,p)=>t+p.tot,0)))}</td>
          <td style={{padding:'9px 14px 9px 28px',color:C.ink,whiteSpace:'nowrap',borderTop:`1.5px solid ${C.line}`}}>{shown.filter(p=>isPaid(p.i.id)).length} betaald</td>
        </tr></tfoot>
      </table>
      </div></div>
    </div>}
    {dlg&&<div style={{position:'fixed',inset:0,background:'rgba(54,48,41,0.6)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:999,padding:20}}>
      <div role="dialog" aria-modal="true" aria-labelledby="hb-titel" style={{width:720,maxWidth:'100%',maxHeight:'88vh',overflowY:'auto',background:C.white,borderRadius:28,padding:'26px 28px 22px',boxSizing:'border-box'}}>
        <h2 id="hb-titel" style={{margin:'0 0 8px',fontSize:24,lineHeight:1.15,fontWeight:600,color:C.deep}}>Herbereken {MNL[mo].toLowerCase()} {yr}</h2>
        <p style={{margin:'0 0 16px',fontSize:15,lineHeight:1.5}}>Van de {dlg.total} bevestigde lessen {dlg.changed===1?'verandert er':'veranderen er'} <b style={{fontWeight:600}}>{dlg.changed}</b>. Wat je zelf hebt ingevoerd bij Uren invoeren blijft zoals het is.</p>
        {dlg.diffs.length>0?<div style={{border:`1.5px solid ${C.deep}`,borderRadius:16,overflow:'hidden'}}><table style={{...tbl,fontSize:14.5}}>
          <thead><tr><th scope="col" style={{...thS,width:'34%'}}>Lesgever</th><th scope="col" style={{...thR,width:'20%'}}>Nu</th><th scope="col" style={{...thR,width:'24%',whiteSpace:'nowrap'}}>Na herberekening</th><th scope="col" style={{...thR,width:'22%'}}>Verschil</th></tr></thead>
          <tbody>{dlg.diffs.map((d,k)=><tr key={k}>
            <th scope="row" style={{textAlign:'left',padding:'8px 14px',fontWeight:500,borderTop:`1px solid ${C.line}`}}>{d.name}</th>
            <td style={{padding:'8px 14px',textAlign:'right',whiteSpace:'nowrap',borderTop:`1px solid ${C.line}`}}>{euro(d.b)}</td>
            <td style={{padding:'8px 14px',textAlign:'right',whiteSpace:'nowrap',fontWeight:600,borderTop:`1px solid ${C.line}`}}>{euro(d.a)}</td>
            <td style={{padding:'8px 14px',textAlign:'right',whiteSpace:'nowrap',borderTop:`1px solid ${C.line}`}}>{d.a<d.b?'min':'plus'} {euro(Math.abs(r2(d.a-d.b)))}</td>
          </tr>)}</tbody>
          <tfoot><tr>
            <th scope="row" style={{textAlign:'left',padding:'9px 14px',fontWeight:600,borderTop:`1.5px solid ${C.line}`}}>Samen</th>
            <td style={{padding:'9px 14px',textAlign:'right',whiteSpace:'nowrap',borderTop:`1.5px solid ${C.line}`}}>{euro(r2(dlg.diffs.reduce((t,d)=>t+d.b,0)))}</td>
            <td style={{padding:'9px 14px',textAlign:'right',whiteSpace:'nowrap',fontWeight:600,borderTop:`1.5px solid ${C.line}`}}>{euro(r2(dlg.diffs.reduce((t,d)=>t+d.a,0)))}</td>
            <td style={{padding:'9px 14px',textAlign:'right',whiteSpace:'nowrap',borderTop:`1.5px solid ${C.line}`}}>{(()=>{const v=r2(dlg.diffs.reduce((t,d)=>t+d.a-d.b,0));return `${v<0?'min':'plus'} ${euro(Math.abs(v))}`})()}</td>
          </tr></tfoot>
        </table></div>
        :<p style={{margin:0,fontSize:14,padding:'12px 16px',borderRadius:16,background:C.tint}}>Geen enkel persoonstotaal verandert. Er wijzigen wel details, bijvoorbeeld een vervanger of een notitie.</p>}
        {dlg.warnings.length>0&&<div style={{marginTop:12,padding:'10px 16px',borderRadius:16,background:'#fff3e1',fontSize:13.5,lineHeight:1.5}}><b style={{fontWeight:600}}>Overgeslagen: deze namen staan niet in Lesgevers. Voeg ze eerst toe.</b>{dlg.warnings.map((w,k)=><div key={k}>{w}</div>)}</div>}
        {dlg.orphans>0&&<p style={{margin:'12px 0 0',fontSize:13.5,color:C.ink}}>{dlg.orphans} bevestigde {dlg.orphans===1?'les staat':'lessen staan'} niet meer in de planning en {dlg.orphans===1?'blijft':'blijven'} ongewijzigd.</p>}
        <div style={{display:'flex',flexWrap:'wrap',justifyContent:'flex-end',gap:10,marginTop:20}}>
          <button autoFocus onClick={()=>closeDlg(false)} style={{...S.btnS,minHeight:44,padding:'0 20px',fontSize:14.5}}>Niets wijzigen</button>
          <button onClick={()=>closeDlg(true)} style={{...S.btnP,minHeight:44,padding:'0 20px',fontSize:14.5}}>{dlg.changed} {dlg.changed===1?'les':'lessen'} bijwerken</button>
        </div>
      </div>
    </div>}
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
    <div style={{display:'flex',gap:0,marginBottom:16,background:'#fff',borderRadius:10,border:'1px solid #e6e1d6',overflow:'hidden',width:'fit-content'}}>
      {[
        {k:'vervanging',l:`Vervangingsnotities`,cnt:subNotes.length},
        {k:'manueel',l:'Manuele notities',cnt:notes.length}
      ].map(t=>(
        <button key={t.k} onClick={()=>setSubTab(t.k)} style={{padding:'9px 20px',border:'none',cursor:'pointer',fontSize:13,fontWeight:600,fontFamily:'inherit',background:subTab===t.k?'#2b49a6':'transparent',color:subTab===t.k?'#b5f0f0':'#363029',display:'flex',alignItems:'center',gap:7,transition:'all 0.15s'}}>
          {t.l}
          <span style={{padding:'1px 7px',borderRadius:20,fontSize:11,fontWeight:700,background:subTab===t.k?'rgba(45,212,191,0.2)':'#edf1fd',color:subTab===t.k?'#b5f0f0':'#363029'}}>{t.cnt}</span>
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
          <div style={{width:4,height:18,background:'#975b00',borderRadius:2}}/>
          <h3 style={{fontSize:14,fontWeight:700,margin:0}}>Notities uit Overzicht lessen</h3>
          <span style={{fontSize:12,color:'#363029'}}>{filteredSub.length} notities</span>
        </div>
        {filteredSub.length===0
          ?<p style={{color:'#363029',fontSize:13,textAlign:'center',padding:'20px 0'}}>
              {subNotes.length===0?'Nog geen vervangingsnotities. Voeg een notitie toe bij een afwezigheid in Overzicht lessen.':'Geen notities voor de geselecteerde filters.'}
            </p>
          :<div style={{display:'flex',flexDirection:'column',gap:8}}>
            {filteredSub.map(n=>(
              <div key={n.id} style={{borderRadius:10,border:'1px solid #fff3e1',padding:'12px 16px',background:'#fff3e1',borderLeft:'3px solid #975b00'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:6,flexWrap:'wrap',gap:6}}>
                  <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
                    <span style={{padding:'1px 7px',borderRadius:20,fontSize:11,fontWeight:600,background:'#fff3e1',color:'#975b00'}}>Vervanging</span>
                    <span style={{fontSize:13,fontWeight:700,color:'#363029'}}>{n.instName}</span>
                    {n.memberRole&&n.memberRole!=='lesgever'&&<span style={{fontSize:11,padding:'1px 6px',borderRadius:20,background:RC[n.memberRole]?.[0]||'#edf1fd',color:RC[n.memberRole]?.[1]||'#363029',fontWeight:600}}>{n.memberRole}</span>}
                    <span style={{fontSize:12,color:'#363029'}}>· {n.locName}</span>
                    <TypeBadge type={n.type}/>
                    {n.sub&&<span style={{fontSize:12,color:'#363029'}}>→ vervanger: <b>{n.sub}</b></span>}
                  </div>
                  <span style={{fontSize:11,color:'#363029',whiteSpace:'nowrap'}}>{fmtDate(n.date)} ({n.dag})</span>
                </div>
                <p style={{margin:0,fontSize:13,color:'#363029',lineHeight:1.5}}>{n.text}</p>
              </div>
            ))}
          </div>
        }
      </div>
    )}

    {/* ── Manuele notities ── */}
    {subTab==='manueel'&&(<>
      <div style={S.card}>
        <h3 style={{fontSize:14,fontWeight:600,margin:'0 0 12px',color:'#363029'}}>Nieuwe notitie toevoegen</h3>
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
          <div style={{width:4,height:18,background:'#b5f0f0',borderRadius:2}}/>
          <h3 style={{fontSize:14,fontWeight:700,margin:0}}>Manuele notities</h3>
          <span style={{fontSize:12,color:'#363029'}}>{filteredMan.length} notities</span>
        </div>
        {filteredMan.length===0
          ?<p style={{color:'#363029',fontSize:13,textAlign:'center',padding:'20px 0'}}>Geen manuele notities gevonden.</p>
          :<div style={{display:'flex',flexDirection:'column',gap:8}}>
            {filteredMan.map((n,i)=>(
              <div key={n.id} style={{borderRadius:10,border:'1px solid #e6e1d6',padding:'12px 16px',background:'#fff',borderLeft:'3px solid #b5f0f0'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:6}}>
                  <div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}>
                    <span style={{fontSize:13,fontWeight:700,color:'#363029'}}>{n.instName||'Algemeen'}</span>
                    {n.locName&&n.locName!=='Algemeen'&&<span style={{fontSize:12,color:'#363029'}}>· {n.locName}</span>}
                    <span style={{fontSize:11,color:'#363029'}}>{fmtDate(n.date)}</span>
                  </div>
                  {del===n.id
                    ?<span style={{display:'flex',gap:4}}>
                        <button onClick={()=>{onLog('notitie_verwijderd',`Manuele notitie verwijderd${n.instName?' voor '+n.instName:''} @ ${n.locName||'Algemeen'}`);onSaveNotes(notes.filter(x=>x.id!==n.id));setDel(null)}} style={{...S.btnSmK,background:'#fee2e2',color:'#dc2626'}}>Ja</button>
                        <button onClick={()=>setDel(null)} style={S.btnSm}>Nee</button>
                      </span>
                    :<button onClick={()=>setDel(n.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#363029',fontSize:16,padding:'0 4px'}}>×</button>
                  }
                </div>
                <p style={{margin:0,fontSize:13,color:'#363029',lineHeight:1.5}}>{n.text}</p>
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
      <thead><tr style={{background:'#2b49a6'}}>{['Naam','Statuut','Kids','Volwas','Coord','Redder','Onthaal','Toez.','H.C.NB','H.C.B','IBAN','E-mail',''].map(h=><th key={h} style={h===''?{...S.th,...STK}:S.th}>{h}</th>)}</tr></thead>
      <tbody>{list.map((i,idx)=>(<tr key={i.id} style={{borderBottom:'1px solid #ffffff',background:idx%2?'#ffffff':'#fff'}}>
        <td style={{...S.td,fontWeight:600}}>{i.name}</td><td style={S.td}><SBadge s={i.status}/></td>
        {['kids','volwassenen','coordinator','redder','onthaalmedewerker','toezichter','hulp_coordinator_np','hulp_coordinator_p'].map(t=><td key={t} style={{...S.td,color:i.rates[t]?'#363029':'#e6e1d6',padding:'8px 10px'}}>{i.rates[t]?'€'+i.rates[t]:'—'}</td>)}
        <td style={{...S.td,fontFamily:'monospace',fontSize:10,color:'#363029',whiteSpace:'nowrap'}}>{i.iban||'—'}</td>
        <td style={{...S.td,fontSize:12,color:'#363029'}}>{i.email||'—'}</td>
        <td style={{...S.td,whiteSpace:'nowrap',...STK}}><button onClick={()=>openEdit(i)} style={{...S.btnSm,marginRight:5}}>✏</button>
          {del===i.id?<span style={{display:'inline-flex',gap:4}}><button onClick={()=>{onLog('lesgever_verwijderd',`Lesgever verwijderd: ${i.name}`);onSave(inst.filter(x=>x.id!==i.id));setDel(null)}} style={{...S.btnSmK,background:'#fee2e2',color:'#dc2626'}}>Ja</button><button onClick={()=>setDel(null)} style={S.btnSm}>Nee</button></span>:<button onClick={()=>setDel(i.id)} style={{background:'none',border:'none',cursor:'pointer',color:'#363029',fontSize:17,padding:'0 4px'}}>×</button>}
        </td>
      </tr>))}</tbody>
    </table></div>{list.length===0&&<p style={{textAlign:'center',padding:24,color:'#363029',fontSize:13}}>Geen resultaten.</p>}</div>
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
        <div style={{background:'#ffffff',borderRadius:8,padding:'7px 12px',marginBottom:12,fontSize:12,color:'#363029'}}>Standaard: Toezichter €14/u · Redder €20/u · Hulp coörd. betalend: €10 (ZST) / €12,50 (VW)</div>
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
          <span style={{fontSize:13,color:'#363029'}}>Ingelogd als:</span>
          <span style={{fontWeight:700,color:'#363029',fontSize:13}}>{username}</span>
          <button onClick={onChangeUser} style={{...S.btnSm,fontSize:11,padding:'3px 8px'}}>Wijzigen</button>
        </div>
      </div>
      <div style={{fontSize:13,color:'#363029',background:'#ffffff',padding:'6px 12px',borderRadius:8}}>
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
          <p style={{color:'#363029',fontWeight:600,margin:0}}>Nog geen acties geregistreerd.</p>
          <p style={{color:'#363029',fontSize:13,marginTop:4}}>Acties worden automatisch bijgehouden zodra je de app gebruikt.</p>
        </div>
      :<div style={{...S.card,padding:0,overflow:'hidden'}}>
        <div style={{overflowX:'auto'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
            <thead>
              <tr style={{background:'#2b49a6'}}>
                {['Tijdstip','Gebruiker','Actie','Beschrijving'].map(h=>(
                  <th key={h} style={{...S.th,color:'#ffffff',padding:'10px 14px'}}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.length===0
                ?<tr><td colSpan={4} style={{...S.td,textAlign:'center',color:'#363029',padding:'24px'}}>Geen acties voor de geselecteerde filters.</td></tr>
                :filtered.map((e,i)=>{
                  const cfg=AC[e.action]||{l:e.action,c:'#363029',bg:'#edf1fd'}
                  return(
                    <tr key={e.id} style={{borderBottom:'1px solid #edf1fd',background:i%2?'#ffffff':'#fff'}}>
                      <td style={{...S.td,whiteSpace:'nowrap',color:'#363029',fontSize:12}}>{fmt(e.timestamp)}</td>
                      <td style={{...S.td,fontWeight:600}}>
                        <span style={{padding:'3px 9px',borderRadius:20,fontSize:12,background:'#edf1fd',color:'#363029',fontWeight:600}}>{e.user}</span>
                      </td>
                      <td style={{...S.td,whiteSpace:'nowrap'}}>
                        <span style={{padding:'3px 9px',borderRadius:20,fontSize:12,fontWeight:600,background:cfg.bg,color:cfg.c}}>{cfg.l}</span>
                      </td>
                      <td style={{...S.td,color:'#363029'}}>{e.description}</td>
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
