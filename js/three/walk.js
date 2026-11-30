// ЖК VILNYI (Ужгород) — first-person walkthrough engine.
// One renderer + scene: environment + complex (four point towers) + floor commons & lifts of the tower / floor the
// walker is on + the target apartment. Controls (desktop + touch), collisions against userData.solid, floor following
// on userData.floor, lift rides (−1, 1 … N per tower), teleports, 360° mode, design switcher, minimap and a HUD.
// Every sibling module (environment, exterior, apartment, commons, materials, cars) is loaded dynamically and is
// optional: when one is missing or throws, the matching fallback below (_fallbackEnv, _fallbackApartment,
// _fallbackCommons, _fallbackOutdoor) keeps the tour usable.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  UNITS, TYPES, BUILDINGS, B_IDS, GEOM, LEVELS, PROJECT, DEFAULT_SEL, SITE_CENTER, PARKING, RAMPS, coresOf, corridorsOf, footprintOf, hallEdgesOf,
  floorY, floorH, floorsOf, liftFloors, topFloor, floorFromY, floorLabel, isGround, unitById, unitsOn, blocksOn, unitLabel, unitToLocal, unitToWorld, unitYaw, money,
  worldToLocal, buildingCenter, interiorOf, plateOf, llToWorld,
} from '../data.js';
import { I18N } from '../i18n.js';
import { driveMixin } from './drive.js';
import { createDynRes, ratioCap } from './dynres.js';   // V11: adaptive resolution
import { warmList, collect as warmCollect, createWatcher } from './warm.js';   // v0.16.1: shader warm-up in slices
import { gameMixin } from './drive-game.js';   // V9: people + police + notice around the drive (the game layer)   // V6: entering cars, vehicle physics, driving HUD (mixed into Walkthrough at the end of this file)

// RADIUS 0.24 (was 0.28): apartment.js keeps 0.27 m free around every piece it places and proves its flats walkable
// with a 0.22 m body; 0.24 leaves a margin on both sides. tools/test-site.py (walk part) walks every room of every
// layout with this code.
const EYE = 1.62, EYE_360 = 1.55, SPEED = 1.4, RUN = 2.4, RADIUS = 0.24, STEP_UP = 0.45, STEP_DOWN = 1.1;
const NAV_CELL = 0.08, NAV_R = [RADIUS + 0.05, RADIUS + 0.01, RADIUS - 0.03];   // route planning inside a flat (see _navOf)
const RAY_HEIGHTS = [0.3, 1.0, 1.6];
const CAR_DEPTH = 1.05;        // lift car centre behind the landing door (m)
// V10-lift: soft music in the lift car (optional module; missing → silence)
let LIFT_AUDIO = null;
import('./lift-audio.js').then(m => { LIFT_AUDIO = m; }).catch(e => console.warn('[walk] lift-audio.js unavailable', e));
const MAX_DPR = 1.75;

// English fallbacks for every HUD string (used when i18n has no such key).
const EN = {
  'walk.lobby': 'Lobby', 'walk.corridor': 'Corridor', 'walk.apartment': 'Apartment', 'walk.balcony': 'Balcony',
  'walk.parking': 'Parking', 'walk.tandem': 'Tandem — sold separately', 'walk.lift': 'Lift', 'walk.floor': 'Floor', 'ul.building': 'Building',
  'walk.reserve': 'Reserve', 'walk.exit': 'Exit', 'walk.design': 'Design', 'walk.day': 'Day', 'walk.dusk': 'Dusk',
  'walk.night': 'Night', 'walk.walk': 'Walk', 'walk.360': '360°', 'walk.rooms': 'Rooms', 'walk.goto': 'Go to',
  'walk.loading': 'Preparing the residence…', 'walk.chooseFloor': 'Choose a floor', 'walk.help': 'How to move',
  'walk.help.title': 'Explore freely', 'walk.help.ok': 'Start exploring',
  'walk.help.drag': 'Drag to look around', 'walk.help.keys': 'W A S D or the arrow keys to walk',
  'walk.help.dblclick': 'Double-click the floor to glide there', 'walk.help.pad': 'Hold the arrows to walk and turn',
  'walk.help.dbltap': 'Double-tap to glide forward', 'walk.help.click': 'Tap doors and lift buttons to use them',
  'walk.help.360': '360° mode: stand still and look around',
  'walk.room.living': 'Living', 'walk.room.kitchen': 'Kitchen', 'walk.room.hall': 'Hall', 'walk.room.bedroom': 'Bedroom',
  'walk.room.bath': 'Bathroom', 'walk.room.storage': 'Storage', 'walk.room.dressing': 'Dressing', 'walk.room.balcony': 'Balcony',
  'walk.room.loggia': 'Loggia', 'walk.room.terrace': 'Terrace', 'walk.upper': 'upper level',
  'walk.photo': 'Photo', 'walk.photoSaved': 'Photo captured',
  'walk.mode3d': 'Free 3D', 'walk.modeReal': 'Photoreal', 'walk.soon': 'Coming soon',
  'walk.settings': 'Settings', 'walk.map': 'Map', 'walk.zoomIn': 'Zoom in', 'walk.zoomOut': 'See more', 'walk.help.pinch': 'Pinch to see more or zoom in',
};
// Driving strings in all 8 site languages (used when the site's i18n has no such key).
const LOCAL_CAR = {};
const CAR_TXT = {
  en: { lights: 'Headlights', sound: 'Engine sound', edge: 'Edge of the site — turn back', enter: 'Enter car', exit: 'Exit car', cockpit: 'Cockpit view', chase: 'Chase view', gas: 'Accelerate', brake: 'Brake / reverse', steer: 'Steer', outside: 'Outside', driving: 'Driving', limit: 'Speed limit', hint: 'W / ↑ accelerate · S / ↓ brake & reverse · A D / ← → steer · C camera · L lights · M sound · F exit', tapCar: 'Tap a car to drive it' },
  he: { lights: 'פנסים', sound: 'צליל מנוע', edge: 'גבול האתר — הסתובבו', enter: 'היכנסו לרכב', exit: 'יציאה מהרכב', cockpit: 'מבט מתא הנהג', chase: 'מבט מאחור', gas: 'האצה', brake: 'בלם / רוורס', steer: 'היגוי', outside: 'בחוץ', driving: 'בנהיגה', limit: 'מהירות מרבית', hint: 'W / ↑ האצה · S / ↓ בלם ורוורס · A D / ← → היגוי · C מצלמה · L פנסים · M צליל · F יציאה', tapCar: 'הקישו על רכב כדי לנהוג בו' },
  uk: { lights: 'Фари', sound: 'Звук двигуна', edge: 'Межа території — розвертайтеся', enter: 'Сісти в авто', exit: 'Вийти з авто', cockpit: 'Вигляд із салону', chase: 'Вигляд ззаду', gas: 'Газ', brake: 'Гальмо / назад', steer: 'Кермо', outside: 'Надворі', driving: 'За кермом', limit: 'Обмеження швидкості', hint: 'W / ↑ газ · S / ↓ гальмо й задній хід · A D / ← → кермо · C камера · L фари · M звук · F вийти', tapCar: 'Торкніться авто, щоб сісти за кермо' },
  ro: { lights: 'Faruri', sound: 'Sunet motor', edge: 'Limita zonei — întoarceți', enter: 'Urcă în mașină', exit: 'Coboară din mașină', cockpit: 'Vedere din habitaclu', chase: 'Vedere din spate', gas: 'Accelerează', brake: 'Frână / marșarier', steer: 'Volan', outside: 'Afară', driving: 'La volan', limit: 'Limită de viteză', hint: 'W / ↑ accelerează · S / ↓ frână și marșarier · A D / ← → volan · C cameră · L faruri · M sunet · F coboară', tapCar: 'Atinge o mașină ca s-o conduci' },
  fr: { lights: 'Phares', sound: 'Son du moteur', edge: 'Limite du site — faites demi-tour', enter: 'Monter à bord', exit: 'Descendre', cockpit: 'Vue cockpit', chase: 'Vue arrière', gas: 'Accélérer', brake: 'Freiner / reculer', steer: 'Volant', outside: 'Extérieur', driving: 'Au volant', limit: 'Limitation de vitesse', hint: 'W / ↑ accélérer · S / ↓ freiner et reculer · A D / ← → volant · C caméra · L phares · M son · F descendre', tapCar: 'Touchez une voiture pour la conduire' },
  it: { lights: 'Fari', sound: 'Suono del motore', edge: 'Confine del complesso — torna indietro', enter: 'Sali a bordo', exit: 'Scendi dall’auto', cockpit: 'Vista abitacolo', chase: 'Vista esterna', gas: 'Accelera', brake: 'Freno / retro', steer: 'Sterzo', outside: 'Esterno', driving: 'Alla guida', limit: 'Limite di velocità', hint: 'W / ↑ accelera · S / ↓ freno e retromarcia · A D / ← → sterzo · C visuale · L fari · M suono · F scendi', tapCar: 'Tocca un’auto per guidarla' },
  de: { lights: 'Scheinwerfer', sound: 'Motorsound', edge: 'Grenze des Areals — bitte wenden', enter: 'Einsteigen', exit: 'Aussteigen', cockpit: 'Cockpit-Ansicht', chase: 'Verfolger-Ansicht', gas: 'Gas geben', brake: 'Bremse / rückwärts', steer: 'Lenken', outside: 'Draußen', driving: 'Am Steuer', limit: 'Tempolimit', hint: 'W / ↑ Gas · S / ↓ Bremse & rückwärts · A D / ← → lenken · C Kamera · L Licht · M Ton · F aussteigen', tapCar: 'Tippen Sie auf ein Auto, um es zu fahren' },
};
for (const [lang, o] of Object.entries(CAR_TXT)) for (const [k, v] of Object.entries(o)) {
  const key = k === 'outside' ? 'walk.outside' : 'walk.car.' + k;
  if (lang === 'en') EN[key] = v;
  (LOCAL_CAR[lang] ||= {})[key] = v;
}
// Strings introduced with the 3D lift panel / open-any-door features, in all 8 site languages
// (used only when the site's i18n has no such key).
const LOCAL = {
  en: { 'walk.mode.live': 'Live 3D', 'walk.mode.photo': 'Real 360°', 'walk.soonApt': 'Photoreal 360° is coming soon for this apartment', 'walk.mode3d': 'Free 3D', 'walk.modeReal': 'Photoreal', 'walk.soon': 'Coming soon', 'walk.reserveThis': 'Reserve this apartment', 'walk.floors': 'Floors', 'walk.tapDoor': 'Tap the door to open it', 'walk.tapKey': 'Tap a floor button on the panel', 'walk.alarm': 'Alarm bell (demo)', 'walk.roomsN': 'rooms', 'walk.status.reserved': 'Reserved', 'walk.status.sold': 'Sold' },
  he: { 'walk.mode.live': '3D חי', 'walk.mode.photo': '360° אמיתי', 'walk.soonApt': 'סיור 360° אמיתי לדירה זו יגיע בקרוב', 'walk.mode3d': '3D חופשי', 'walk.modeReal': 'מציאותי', 'walk.soon': 'בקרוב', 'walk.reserveThis': 'שריינו את הדירה הזו', 'walk.floors': 'קומות', 'walk.tapDoor': 'הקישו על הדלת כדי לפתוח אותה', 'walk.tapKey': 'הקישו על כפתור הקומה בלוח המעלית', 'walk.alarm': 'פעמון אזעקה (הדגמה)', 'walk.roomsN': 'חד׳', 'walk.status.reserved': 'משוריינת', 'walk.status.sold': 'נמכרה', 'walk.lift': 'מעלית', 'walk.floor': 'קומה', 'walk.corridor': 'מסדרון', 'walk.room.loggia': 'לוג׳יה', 'walk.room.terrace': 'מרפסת גג', 'walk.room.storage': 'מחסן', 'walk.room.dressing': 'חדר ארונות' },
  uk: { 'walk.mode.live': '3D наживо', 'walk.mode.photo': '360° реальне', 'walk.soonApt': 'Фотореалістичний 360° для цієї квартири незабаром', 'walk.mode3d': 'Вільний 3D', 'walk.modeReal': 'Фотореалізм', 'walk.soon': 'Незабаром', 'walk.reserveThis': 'Забронювати цю квартиру', 'walk.floors': 'Поверхи', 'walk.tapDoor': 'Торкніться дверей, щоб відчинити', 'walk.tapKey': 'Натисніть кнопку поверху на панелі', 'walk.alarm': 'Кнопка виклику (демо)', 'walk.roomsN': 'кімн.', 'walk.status.reserved': 'Заброньована', 'walk.status.sold': 'Продана' },
  ro: { 'walk.mode.live': '3D live', 'walk.mode.photo': '360° real', 'walk.soonApt': 'Turul 360° fotorealist pentru acest apartament vine în curând', 'walk.mode3d': '3D liber', 'walk.modeReal': 'Fotorealist', 'walk.soon': 'În curând', 'walk.reserveThis': 'Rezervă acest apartament', 'walk.floors': 'Etaje', 'walk.tapDoor': 'Atinge ușa pentru a o deschide', 'walk.tapKey': 'Apasă butonul etajului de pe panou', 'walk.alarm': 'Alarmă (demo)', 'walk.roomsN': 'camere', 'walk.status.reserved': 'Rezervat', 'walk.status.sold': 'Vândut' },
  fr: { 'walk.mode.live': '3D en direct', 'walk.mode.photo': '360° réel', 'walk.soonApt': 'Le 360° photoréaliste de cet appartement arrive bientôt', 'walk.mode3d': '3D libre', 'walk.modeReal': 'Photoréaliste', 'walk.soon': 'Bientôt', 'walk.reserveThis': 'Réserver cet appartement', 'walk.floors': 'Étages', 'walk.tapDoor': 'Touchez la porte pour l’ouvrir', 'walk.tapKey': 'Appuyez sur un bouton d’étage du panneau', 'walk.alarm': 'Alarme (démo)', 'walk.roomsN': 'pièces', 'walk.status.reserved': 'Réservé', 'walk.status.sold': 'Vendu' },
  it: { 'walk.mode.live': '3D dal vivo', 'walk.mode.photo': '360° reale', 'walk.soonApt': 'Il 360° fotorealistico di questo appartamento arriverà presto', 'walk.mode3d': '3D libero', 'walk.modeReal': 'Fotorealistico', 'walk.soon': 'Presto disponibile', 'walk.reserveThis': 'Prenota questo appartamento', 'walk.floors': 'Piani', 'walk.tapDoor': 'Tocca la porta per aprirla', 'walk.tapKey': 'Premi il pulsante del piano sul pannello', 'walk.alarm': 'Allarme (demo)', 'walk.roomsN': 'locali', 'walk.status.reserved': 'Riservato', 'walk.status.sold': 'Venduto' },
  de: { 'walk.mode.live': '3D live', 'walk.mode.photo': '360° real', 'walk.soonApt': 'Fotorealistisches 360° für diese Wohnung folgt in Kürze', 'walk.mode3d': 'Freies 3D', 'walk.modeReal': 'Fotorealistisch', 'walk.soon': 'Demnächst', 'walk.reserveThis': 'Diese Wohnung reservieren', 'walk.floors': 'Etagen', 'walk.tapDoor': 'Tippen Sie auf die Tür, um sie zu öffnen', 'walk.tapKey': 'Tippen Sie auf eine Etagentaste', 'walk.alarm': 'Notruf (Demo)', 'walk.roomsN': 'Zimmer', 'walk.status.reserved': 'Reserviert', 'walk.status.sold': 'Verkauft' },
};
// Balcony / loggia / terrace doors open on approach or on tap: first-time hint, all 8 site languages.
const BALCONY_DOOR_TXT = {
  en: 'Balcony doors open as you approach — or tap a door to open and close it',
  he: 'דלתות המרפסת נפתחות כשמתקרבים אליהן — אפשר גם להקיש על הדלת כדי לפתוח ולסגור',
  ro: 'Ușile de balcon se deschid când vă apropiați — sau atingeți ușa pentru a o deschide și închide',
  uk: 'Балконні двері відчиняються, коли ви підходите, — або торкніться дверей, щоб відчинити й зачинити їх',
  fr: 'Les portes du balcon s’ouvrent à votre approche — ou touchez la porte pour l’ouvrir et la fermer',
  it: 'Le porte del balcone si aprono quando ti avvicini — oppure tocca la porta per aprirla e chiuderla',
  de: 'Die Balkontüren öffnen sich, wenn Sie sich nähern — oder tippen Sie auf die Tür, um sie zu öffnen und zu schließen',
};
for (const [l, v] of Object.entries(BALCONY_DOOR_TXT)) (LOCAL[l] ||= {})['walk.balconyDoorHint'] = v;
// Doorbells, the apartment door-entry monitor and the entrance video intercom: all 8 site languages.
const BELL_TXT = {
  uk: { entrance: 'Вхід', 'bell.ring': 'Дзвонимо до квартири {n}…', 'bell.hint': 'Подзвоніть у дзвінок біля дверей', 'mon.open': 'Двері відчинено',
    'ic.title': 'Домофон', 'ic.prompt': 'Введіть номер квартири', 'ic.range': 'Квартири {a}–{b}', 'ic.stair': 'У цьому будинку', 'ic.call': 'Виклик', 'ic.del': 'Стерти',
    'ic.concierge': 'Викликати консьєржа', 'ic.mine': 'Моя квартира', 'ic.calling': 'Викликаємо квартиру {n}…', 'ic.callingCg': 'Викликаємо консьєржа…',
    'ic.answer': 'Квартира {n} відповіла — двері відчинено, заходьте.', 'ic.none': 'У цьому будинку немає квартири {n}',
    'ic.goApt': 'Пройти до цієї квартири', 'ic.enter': 'Увійти до лобі', 'ic.again': 'Інша квартира', 'ic.close': 'Закрити', 'ic.locked': 'Двері зачинено — скористайтеся домофоном поруч' },
  en: { entrance: 'Entrance', 'bell.ring': 'Ringing apartment {n}…', 'bell.hint': 'Ring the bell beside the door', 'mon.open': 'Door opened',
    'ic.title': 'Intercom', 'ic.prompt': 'Enter the apartment number', 'ic.range': 'Apartments {a}–{b}', 'ic.stair': 'This building', 'ic.call': 'Call', 'ic.del': 'Delete',
    'ic.concierge': 'Call concierge', 'ic.mine': 'My apartment', 'ic.calling': 'Calling apartment {n}…', 'ic.callingCg': 'Calling the concierge…',
    'ic.answer': 'Apartment {n} answered — the door is open, please come in.', 'ic.none': 'There is no apartment {n} in this building',
    'ic.goApt': 'Go to this apartment', 'ic.enter': 'Enter the lobby', 'ic.again': 'Another apartment', 'ic.close': 'Close', 'ic.locked': 'The door is locked — use the intercom beside it' },
  he: { entrance: 'כניסה', 'bell.ring': 'מצלצלים בדירה {n}…', 'bell.hint': 'צלצלו בפעמון שליד הדלת', 'mon.open': 'הדלת נפתחה',
    'ic.title': 'אינטרקום', 'ic.prompt': 'הקישו את מספר הדירה', 'ic.range': 'דירות {a}–{b}', 'ic.stair': 'בבניין זה', 'ic.call': 'חיוג', 'ic.del': 'מחיקה',
    'ic.concierge': 'קריאה לקונסיירז׳', 'ic.mine': 'הדירה שלי', 'ic.calling': 'מחייגים לדירה {n}…', 'ic.callingCg': 'מחייגים לקונסיירז׳…',
    'ic.answer': 'דירה {n} ענתה — הדלת פתוחה, היכנסו בבקשה.', 'ic.none': 'אין דירה {n} בבניין הזה',
    'ic.goApt': 'אל הדירה הזו', 'ic.enter': 'כניסה ללובי', 'ic.again': 'דירה אחרת', 'ic.close': 'סגירה', 'ic.locked': 'הדלת נעולה — השתמשו באינטרקום שלצידה' },
  ro: { entrance: 'Intrare', 'bell.ring': 'Sunăm la apartamentul {n}…', 'bell.hint': 'Sunați la soneria de lângă ușă', 'mon.open': 'Ușa s-a deschis',
    'ic.title': 'Interfon', 'ic.prompt': 'Introduceți numărul apartamentului', 'ic.range': 'Apartamentele {a}–{b}', 'ic.stair': 'În acest bloc', 'ic.call': 'Apelează', 'ic.del': 'Șterge',
    'ic.concierge': 'Sună la concierge', 'ic.mine': 'Apartamentul meu', 'ic.calling': 'Se apelează apartamentul {n}…', 'ic.callingCg': 'Se apelează concierge-ul…',
    'ic.answer': 'Apartamentul {n} a răspuns — ușa este deschisă, poftiți.', 'ic.none': 'Nu există apartamentul {n} în acest bloc',
    'ic.goApt': 'Mergi la acest apartament', 'ic.enter': 'Intră în hol', 'ic.again': 'Alt apartament', 'ic.close': 'Închide', 'ic.locked': 'Ușa este încuiată — folosiți interfonul de lângă ea' },
  fr: { entrance: 'Entrée', 'bell.ring': 'On sonne à l’appartement {n}…', 'bell.hint': 'Sonnez à côté de la porte', 'mon.open': 'Porte ouverte',
    'ic.title': 'Interphone', 'ic.prompt': 'Composez le numéro de l’appartement', 'ic.range': 'Appartements {a}–{b}', 'ic.stair': 'Dans cet immeuble', 'ic.call': 'Appeler', 'ic.del': 'Effacer',
    'ic.concierge': 'Appeler le concierge', 'ic.mine': 'Mon appartement', 'ic.calling': 'Appel de l’appartement {n}…', 'ic.callingCg': 'Appel du concierge…',
    'ic.answer': 'L’appartement {n} a répondu — la porte est ouverte, entrez.', 'ic.none': 'Il n’y a pas d’appartement {n} dans cet immeuble',
    'ic.goApt': 'Aller à cet appartement', 'ic.enter': 'Entrer dans le hall', 'ic.again': 'Autre appartement', 'ic.close': 'Fermer', 'ic.locked': 'La porte est verrouillée — utilisez l’interphone à côté' },
  it: { entrance: 'Ingresso', 'bell.ring': 'Suoniamo all’appartamento {n}…', 'bell.hint': 'Suona il campanello accanto alla porta', 'mon.open': 'Porta aperta',
    'ic.title': 'Citofono', 'ic.prompt': 'Digita il numero dell’appartamento', 'ic.range': 'Appartamenti {a}–{b}', 'ic.stair': 'In questo edificio', 'ic.call': 'Chiama', 'ic.del': 'Cancella',
    'ic.concierge': 'Chiama il concierge', 'ic.mine': 'Il mio appartamento', 'ic.calling': 'Chiamata all’appartamento {n}…', 'ic.callingCg': 'Chiamata al concierge…',
    'ic.answer': 'L’appartamento {n} ha risposto — la porta è aperta, prego.', 'ic.none': 'Non esiste l’appartamento {n} in questo edificio',
    'ic.goApt': 'Vai a questo appartamento', 'ic.enter': 'Entra nella lobby', 'ic.again': 'Altro appartamento', 'ic.close': 'Chiudi', 'ic.locked': 'La porta è chiusa — usa il citofono accanto' },
  de: { entrance: 'Eingang', 'bell.ring': 'Es klingelt bei Wohnung {n}…', 'bell.hint': 'Klingeln Sie neben der Tür', 'mon.open': 'Tür geöffnet',
    'ic.title': 'Gegensprechanlage', 'ic.prompt': 'Wohnungsnummer eingeben', 'ic.range': 'Wohnungen {a}–{b}', 'ic.stair': 'In diesem Haus', 'ic.call': 'Anrufen', 'ic.del': 'Löschen',
    'ic.concierge': 'Concierge rufen', 'ic.mine': 'Meine Wohnung', 'ic.calling': 'Wohnung {n} wird gerufen…', 'ic.callingCg': 'Concierge wird gerufen…',
    'ic.answer': 'Wohnung {n} hat geöffnet — die Tür ist offen, bitte eintreten.', 'ic.none': 'In diesem Haus gibt es keine Wohnung {n}',
    'ic.goApt': 'Zu dieser Wohnung gehen', 'ic.enter': 'Lobby betreten', 'ic.again': 'Andere Wohnung', 'ic.close': 'Schließen', 'ic.locked': 'Die Tür ist verschlossen — bitte die Gegensprechanlage daneben benutzen' },
};
for (const [l, o] of Object.entries(BELL_TXT)) for (const [k, v] of Object.entries(o)) (LOCAL[l] ||= {})['walk.' + k] = v;
// Strings of this project's walkthrough that the site dictionaries do not have (see notes/T17.md, "KEYS FOR I18N").
const SITE_TXT = {
  uk: { yard: 'Двір', noModel: 'Для цієї квартири 3D-інтер’єр недоступний — показано спрощений об’єм', simple: 'Спрощений вигляд' },
  en: { yard: 'Courtyard', noModel: 'No 3D interior for this apartment — a simplified volume is shown', simple: 'Simplified view' },
  he: { yard: 'חצר', noModel: 'אין פנים תלת־ממדי לדירה זו — מוצג נפח פשוט', simple: 'תצוגה פשוטה' },
  ro: { yard: 'Curte', noModel: 'Fără interior 3D pentru acest apartament — se afișează un volum simplificat', simple: 'Vedere simplificată' },
  fr: { yard: 'Cour', noModel: 'Pas d’intérieur 3D pour cet appartement — un volume simplifié est affiché', simple: 'Vue simplifiée' },
  it: { yard: 'Cortile', noModel: 'Nessun interno 3D per questo appartamento — è mostrato un volume semplificato', simple: 'Vista semplificata' },
  de: { yard: 'Innenhof', noModel: 'Kein 3D-Interieur für diese Wohnung — ein vereinfachtes Volumen wird gezeigt', simple: 'Vereinfachte Ansicht' },
};
for (const [l, o] of Object.entries(SITE_TXT)) for (const [k, v] of Object.entries(o)) (LOCAL[l] ||= {})['walk.' + k] = v;
const ENTRY_HOLD_MS = 9000, ENTRY_UNLOCK_MS = 600000, ENTRY_GRACE_MS = 25000;   // lobby doors after an intercom release / after leaving
const INTERCOM_DX = 0.95 + 0.42;   // the intercom totem stands this far beside the entrance axis (commons.js)
const BD_OPEN_R = 1.4, BD_CLOSE_R = 2.5, BD_CLOSE_S = 2, BD_REARM_R = 1.9, BD_HINT_R = 2.4;
const MAX_APTS = 2;          // apartments kept loaded at once (the farthest one is disposed)
const LIGHT_SLOTS = 8;       // fixed pool of apartment point lights → the light count never changes (no shader recompiles)
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const HFOV_MIN = 30, HFOV_MAX = 110, HFOV_PORTRAIT = 78, VFOV_LANDSCAPE = 68, HFOV_LANDSCAPE_MAX = 100, VFOV_CAP = 150;
const IDLE_FADE_MS = 4000;
const ICON_GEAR = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8.96 4.6H9a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.04a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15z"/></svg>';
const ICON_MAP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/></svg>';
const FALLBACK_STYLES = [
  { id: 'milano', name: { he: 'מילאנו', en: 'Milano' } },
  { id: 'nordic', name: { he: 'נורדי', en: 'Nordic' } },
  { id: 'riviera', name: { he: 'ריביירה', en: 'Riviera' } },
  { id: 'monaco', name: { he: 'מונאקו', en: 'Monaco' } },
  { id: 'kyoto', name: { he: 'קיוטו', en: 'Kyoto' } }, { id: 'paris', name: { he: 'פריז', en: 'Paris' } },
];
const OUTDOOR = new Set(['balcony', 'loggia', 'terrace']);
// V3-ui: the finish styles offered to buyers = PROJECT.styles (ids of materials.js STYLES, in display order). Every
// selector lists exactly these; a style that is not offered (an old stored choice, a foreign opts.styleId) → the first.
const OFFERED = (Array.isArray(PROJECT.styles) && PROJECT.styles.length ? PROJECT.styles : FALLBACK_STYLES.map(s => s.id)).slice();
const offeredStyle = id => (OFFERED.includes(id) ? id : OFFERED[0]);
const offeredList = all => { const L = OFFERED.map(id => all.find(s => s.id === id)).filter(Boolean); return L.length ? L : all; };
// Time of day: one stored preference for the walkthrough, the hero / finder 3D (app.js) and the 360° viewer.
const TIME_KEY = 'vrc.time', TIME_MODES = ['day', 'dusk', 'night'];
const LAMP_K = { day: 0.3, dusk: 0.9, night: 1 };            // apartment lamps: share of their full intensity
const ROOM_AMBIENT = { day: 1, dusk: 0.75, night: 0.42 };     // interior image-based light (RoomEnvironment) per mode
const timeModeOf = m => (TIME_MODES.includes(m) ? m : 'dusk');
const ICON_TIME = {
  day: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/></svg>',
  dusk: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17h16M7 17a5 5 0 0 1 10 0M12 7v2.5M5.5 10.5l1.6 1.2M18.5 10.5l-1.6 1.2M8 20.5h8"/></svg>',
  night: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/></svg>',
};

// ---------- small helpers ----------
const damp = (k, dt) => 1 - Math.exp(-k * dt);
const lerpN = (a, b, t) => a + (b - a) * t;
const wrapPi = a => Math.atan2(Math.sin(a), Math.cos(a));
const yawFromDir = (dx, dz) => Math.atan2(-dx, -dz);
// (worldToLocal comes from data.js)
function localToWorldXZ(bId, x, z) {
  const b = BUILDINGS[bId], c = Math.cos(b.rotY), s = Math.sin(b.rotY);
  return [b.origin[0] + x * c + z * s, b.origin[1] - x * s + z * c];
}
function dirToWorld(bId, dx, dz) { const r = BUILDINGS[bId].rotY, c = Math.cos(r), s = Math.sin(r); return [dx * c + dz * s, -dx * s + dz * c]; }
function localToUnit(unit, x, z) {
  const f = unit.frame, dx = x - f.o[0], dz = z - f.o[1];
  return [dx * f.U[0] + dz * f.U[1], dx * f.V[0] + dz * f.V[1]];
}
function pointInPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// distance from a point to an axis-aligned rect {x0,x1,z0,z1} (0 inside)
// Geometry of a door record of apartment.js in unit-local coordinates: centre p on the wall's centre line, unit vector
// dir along the wall, normal n (for a balcony door: pointing out), half width hw, wall thickness t. The real-interior
// builder gives p / dir / n / w / t (any wall direction, slanted facades included); the box builder's records
// (p0, p1, v along u — or p0 = p1, a0…a1 along v, out) are translated.
const _doorG = new WeakMap();      // (data records are shared by all floors and must not be written to)
function doorG(d) {
  const c = _doorG.get(d); if (c) return c;
  let p, dir, n;
  if (d.p && d.dir) { p = [d.p[0], d.p[1]]; dir = [d.dir[0], d.dir[1]]; n = d.n ? [d.n[0], d.n[1]] : [-dir[1], dir[0]]; }
  else if (d.axis === 'v' || (d.p0 === d.p1 && isFinite(d.a0) && d.a1 > d.a0)) { p = [d.p0, (d.a0 + d.a1) / 2]; dir = [0, 1]; n = [d.out < 0 ? -1 : 1, 0]; }
  else { p = [(d.p0 + d.p1) / 2, d.v]; dir = [1, 0]; n = [0, 1]; }
  const L = Math.hypot(dir[0], dir[1]) || 1; dir[0] /= L; dir[1] /= L;
  const hw = d.w > 0 ? d.w / 2 : Math.abs(dir[0]) > 0.5 ? (d.p1 - d.p0) / 2 : (d.a1 - d.a0) / 2;
  const g = { p, dir, n, hw: Math.max(0.25, hw || 0.45), t: Math.max(0, +d.t || 0.2) };
  _doorG.set(d, g); return g;
}
function distToPoly(u, v, poly) {
  let m = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], az = poly[j][1], dx = poly[i][0] - ax, dz = poly[i][1] - az, k = Math.max(0, Math.min(1, ((u - ax) * dx + (v - az) * dz) / (dx * dx + dz * dz || 1)));
    m = Math.min(m, Math.hypot(u - ax - dx * k, v - az - dz * k));
  }
  return m;
}
function rectDist(r, x, z) { return Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1)); }
function bboxOf(pts) { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (const [x, z] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; } return { x0, x1, z0, z1 }; }
function polyCentroid(poly) { let x = 0, y = 0; for (const p of poly) { x += p[0]; y += p[1]; } return [x / poly.length, y / poly.length]; }
function isTouchDevice() { return (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window; }
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
function disposeMaterial(m) {
  if (!m) return;
  for (const k in m) { const v = m[k]; if (v && v.isTexture) v.dispose(); }
  if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u && u.value && u.value.isTexture) u.value.dispose();
  m.dispose();
}
function disposeTree(root) {
  root.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(disposeMaterial);
    if (o.isInstancedMesh && o.dispose) o.dispose();
  });
}
function tween(dur, fn) {
  return new Promise(res => {
    const t0 = performance.now();
    const step = () => { const k = Math.min(1, (performance.now() - t0) / dur); fn(k < 1 ? k * k * (3 - 2 * k) : 1); k < 1 ? requestAnimationFrame(step) : res(); };
    step();
  });
}

// Load the sibling modules; any that is missing or throws is replaced by null (the walkthrough degrades gracefully).
async function loadModules(injected = {}) {
  const out = { ...injected };
  const tryImport = async (key, path) => {
    if (out[key]) return;
    try { out[key] = await import(path); } catch (e) { console.warn(`[walk] ${path} unavailable — continuing without it`, e); out[key] = null; }
  };
  await Promise.all([
    tryImport('environment', './environment.js'), tryImport('exterior', './exterior.js'),
    tryImport('apartment', './apartment.js'), tryImport('commons', './commons.js'), tryImport('materials', './materials.js'),
    tryImport('cars', './cars.js'),
  ]);
  return out;
}

// ---------- fast start: pre-warm + streaming (loading flow only) ----------
// The walkthrough opens on the apartment alone; corridor/lifts, then sky/neighbourhood, exterior and cars stream
// in right after the first frame. The final light set is reserved from the start with zero-intensity stand-ins
// ("ghosts", swapped 1:1 for the real lights as they arrive), and the fog type is set up front — so the shader
// programs compiled for the first frame stay valid and nothing recompiles when the world arrives.
// prewarmWalk() (called by the page in idle time) loads the modules, gets the textures from the worker, builds the
// target apartment and compiles its programs into a spare renderer that the next Walkthrough adopts.
// ---- apartment door-entry monitor: a slim black-glass video panel on the hall wall beside the entrance door. Built
// here as an overlay (shared geometry / materials, 2 draw calls per loaded apartment); the screen is unlit.
const MON = {};
function monitorTex(ring) {
  const W = 512, H = 370, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), TAU = Math.PI * 2;
  g.fillStyle = '#070709'; g.fillRect(0, 0, W, H);
  const sx = 14, sy = 12, sw = 484, sh = 268, vx = sx + sw / 2, vy = sy + sh * 0.42, ew = 46, eh = 30;
  const quad = (pts, fill) => { g.fillStyle = fill; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); };
  g.save(); g.beginPath(); g.rect(sx, sy, sw, sh); g.clip();
  // the corridor as the door camera sees it: walls, ceiling cove, runner and the neighbours' doors converge on one point
  const wl = g.createLinearGradient(sx, 0, sx + sw, 0);
  wl.addColorStop(0, '#8d7a62'); wl.addColorStop(0.42, '#3c3228'); wl.addColorStop(0.58, '#3c3228'); wl.addColorStop(1, '#8d7a62');
  g.fillStyle = wl; g.fillRect(sx, sy, sw, sh);
  quad([[sx, sy], [sx + sw, sy], [vx + ew, vy - eh], [vx - ew, vy - eh]], '#d8cdb8');
  quad([[sx, sy + sh], [sx + sw, sy + sh], [vx + ew, vy + eh], [vx - ew, vy + eh]], '#b3a691');
  quad([[sx + sw * 0.3, sy + sh], [sx + sw * 0.7, sy + sh], [vx + ew * 0.4, vy + eh], [vx - ew * 0.4, vy + eh]], '#39445a');
  quad([[vx - ew, vy - eh], [vx + ew, vy - eh], [vx + ew, vy + eh], [vx - ew, vy + eh]], '#2a231c');
  quad([[vx - 14, vy - 20], [vx + 14, vy - 20], [vx + 14, vy + 22], [vx - 14, vy + 22]], '#9db4c9');
  for (const s of [-1, 1]) {
    const ex = s < 0 ? sx : sx + sw, X = t => ex + (vx + s * ew - ex) * t, Yt = t => sy + (vy - eh - sy) * t, Yb = t => sy + sh + (vy + eh - sy - sh) * t;
    for (const [t0, t1] of [[0.2, 0.42], [0.58, 0.7], [0.8, 0.86]]) {
      const top = t => Yt(t) + (Yb(t) - Yt(t)) * 0.2;
      quad([[X(t0), top(t0)], [X(t1), top(t1)], [X(t1), Yb(t1)], [X(t0), Yb(t0)]], '#2b1c12');
      g.fillStyle = '#d9b46c'; g.fillRect(X(t1) - s * 6 - 2, (top(t1) + Yb(t1)) / 2, 4, 4);
    }
    g.strokeStyle = 'rgba(255,224,176,0.9)'; g.lineWidth = 3; g.beginPath(); g.moveTo(X(0), Yt(0) + 14); g.lineTo(X(1), Yt(1) + 2); g.stroke();
  }
  if (ring) {   // a visitor at the door
    g.fillStyle = '#17120e'; g.beginPath(); g.arc(vx + 6, sy + 128, 46, 0, TAU); g.fill();
    g.beginPath(); g.ellipse(vx + 6, sy + sh + 30, 128, 104, 0, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,214,150,0.55)'; g.lineWidth = 3; g.beginPath(); g.arc(vx + 6, sy + 128, 46, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
  }
  const vg = g.createRadialGradient(vx, sy + sh / 2, sh * 0.35, vx, sy + sh / 2, sw * 0.68);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, ring ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.72)');
  g.fillStyle = vg; g.fillRect(sx, sy, sw, sh);
  if (!ring) { g.fillStyle = 'rgba(8,12,20,0.38)'; g.fillRect(sx, sy, sw, sh); }
  g.fillStyle = '#ff5346'; g.beginPath(); g.arc(sx + 22, sy + 22, 6, 0, TAU); g.fill();
  if (ring) {   // bell badge with sound arcs
    const bx = sx + sw - 46, by = sy + 44;
    g.fillStyle = '#f0cf8a'; g.beginPath(); g.arc(bx, by + 4, 15, Math.PI, TAU); g.lineTo(bx + 19, by + 14); g.lineTo(bx - 19, by + 14); g.closePath(); g.fill();
    g.beginPath(); g.arc(bx, by + 19, 4.5, 0, TAU); g.fill();
    g.strokeStyle = '#f0cf8a'; g.lineWidth = 3;
    for (const r of [26, 35]) for (const s of [-1, 1]) { g.beginPath(); g.arc(bx, by + 2, r, s < 0 ? Math.PI * 1.08 : Math.PI * 1.72, s < 0 ? Math.PI * 1.28 : Math.PI * 1.92); g.stroke(); }
  }
  g.restore();
  g.strokeStyle = ring ? '#e6c987' : '#3a3a42'; g.lineWidth = 2; g.strokeRect(sx, sy, sw, sh);
  // keys: speaker · door release (brass) · mute
  const ky = 326;
  for (const [x, main] of [[176, 0], [256, 1], [336, 0]]) {
    g.beginPath(); g.arc(x, ky, main ? 27 : 21, 0, TAU);
    if (main) { const gr = g.createLinearGradient(x - 27, ky - 27, x + 27, ky + 27); gr.addColorStop(0, '#f3dca0'); gr.addColorStop(1, '#a87f3c'); g.fillStyle = gr; g.fill(); }
    else { g.fillStyle = '#17171b'; g.fill(); g.strokeStyle = '#5a5a64'; g.lineWidth = 2; g.stroke(); }
  }
  g.strokeStyle = '#20160a'; g.fillStyle = '#20160a'; g.lineWidth = 4; g.lineCap = 'round';   // key glyph
  g.beginPath(); g.arc(247, ky, 7, 0, TAU); g.stroke(); g.beginPath(); g.moveTo(254, ky); g.lineTo(272, ky); g.moveTo(266, ky); g.lineTo(266, ky + 7); g.moveTo(272, ky); g.lineTo(272, ky + 6); g.stroke();
  g.fillStyle = '#b9b9c4'; g.strokeStyle = '#b9b9c4'; g.lineWidth = 2.5;
  quad([[166, ky - 4], [171, ky - 4], [178, ky - 10], [178, ky + 10], [171, ky + 4], [166, ky + 4]], '#b9b9c4');
  g.beginPath(); g.arc(178, ky, 8, -0.8, 0.8); g.stroke();
  g.beginPath(); g.arc(336, ky + 1, 8, Math.PI, TAU); g.lineTo(346, ky + 6); g.lineTo(326, ky + 6); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(325, ky - 11); g.lineTo(347, ky + 11); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function monitorParts() {
  if (MON.body) return MON;
  MON.body = new THREE.BoxGeometry(0.24, 0.178, 0.02).translate(0, 0, 0.01);
  MON.face = new THREE.PlaneGeometry(0.226, 0.1635).translate(0, 0, 0.0206);
  MON.shell = new THREE.MeshStandardMaterial({ color: 0x0d0d10, roughness: 0.16, metalness: 0.45, envMapIntensity: 1.1 });
  MON.idle = new THREE.MeshBasicMaterial({ map: monitorTex(false), color: 0xd8d8d8 });
  MON.ring = new THREE.MeshBasicMaterial({ map: monitorTex(true), color: 0xffffff });
  return MON;
}
const mark = n => { try { performance.mark('walk:' + n); } catch { /* old browsers */ } };
const GHOSTS = { PointLight: 5, HemisphereLight: 2, DirectionalLight: 1, SpotLight: 1 };   // commons rig + sky + car headlights
const LIGHT_TOTALS = { ...GHOSTS, PointLight: GHOSTS.PointLight + LIGHT_SLOTS + 1 };   // + the apartment light pool + V11: the police light slot (this._polLight, lent to police.js)
function makeGhosts() {
  const out = [];
  for (const [type, n] of Object.entries(GHOSTS)) for (let i = 0; i < n; i++) {
    const l = new THREE[type](); l.intensity = 0; l.name = 'walk-ghost-light'; l.userData._ghost = type; out.push(l);
  }
  return out;
}
const FOG_PLACEHOLDER = () => new THREE.FogExp2(0x0b0d14, 0);
let SPARE = null;                   // { renderer, roomEnv } — compiled programs live in its GL context
const PREBUILT = new Map();         // `${unitId}|${styleId}` → apartment built during pre-warm (taken by _loadApt)
let _modsP = null, _warmTok = 0;
const idle = (timeout = 400) => new Promise(r => (typeof requestIdleCallback === 'function' ? requestIdleCallback(r, { timeout }) : setTimeout(r, 30)));
function makeRenderer() { return new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); }
function roomEnvFor(renderer, k = 1) {          // k < 1: the same room, dimmed (evening / night ambient)
  const pm = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment(renderer);
  if (k !== 1) room.traverse(o => { if (o.isLight) o.intensity *= k; else if (o.material && o.material.isMeshBasicMaterial) o.material.color.multiplyScalar(k); });
  const tex = pm.fromScene(room, 0.04).texture;
  room.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); });
  pm.dispose();
  return tex;
}
/** Load the walkthrough's modules (cached; also used by the page to warm the HTTP/module cache). */
export function preloadWalkModules() { return (_modsP ||= loadModules()); }
/** Cancel an unfinished pre-warm (the page calls this when the walkthrough opens). */
export function cancelPrewarm() { _warmTok++; }
/**
 * Idle-time pre-warm for one apartment: modules → textures (worker) → apartment build → shader programs, each step in
 * its own idle slot; stops early when cancelled. Safe to call repeatedly (a newer call supersedes an older one).
 */
export async function prewarmWalk({ unitId, styleId = 'milano', shaders = true } = {}) {
  const tok = ++_warmTok, live = () => tok === _warmTok;
  try {
    const M = await preloadWalkModules();
    if (!live() || !M.materials) return false;
    if (M.materials.prewarmTextures) await M.materials.prewarmTextures(styleId);
    const unit = unitId && unitById(unitId);
    if (!live() || !shaders || !unit || unit.walk === false || !M.apartment || !M.apartment.buildApartment) return true;
    const key = unit.id + '|' + styleId;
    await idle(); if (!live()) return false;
    if (!M.materials.hasMaterials || !M.materials.hasMaterials(styleId)) { M.materials.getMaterials(styleId); await idle(); if (!live()) return false; }
    let apt = PREBUILT.get(key);
    if (!apt) {
      PREBUILT.clear();                                   // keep one: the apartment whose panel is open
      apt = M.apartment.buildApartment(unit, styleId, {});
      if (!apt || !apt.group) return false;
      PREBUILT.set(key, apt);
    }
    await idle(); if (!live()) return false;
    if (SPARE && SPARE.slow) return true;
    if (!SPARE) {
      const renderer = makeRenderer();
      renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.shadowMap.enabled = false;
      SPARE = { renderer, roomEnv: roomEnvFor(renderer), done: new Set() };
      await idle(); if (!live()) return false;
    }
    // A scene with the walkthrough's first-frame state: same light set, fog type and interior IBL → same programs.
    const r = SPARE.renderer, scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(70, 1, 0.08, 6000);
    scene.fog = FOG_PLACEHOLDER(); scene.environment = SPARE.roomEnv;
    for (let i = 0; i < LIGHT_TOTALS.PointLight - GHOSTS.PointLight; i++) scene.add(new THREE.PointLight(0xffe2b8, 0, 7.5, 1.6));
    for (const g of makeGhosts()) scene.add(g);
    {   // (compile() takes the lights from `scene` + the proxy only: the apartment's own lamps are not counted)
      // One not-yet-compiled material per idle slot (a compile can block the main thread briefly). A shallow clone
      // stands in for the mesh (same geometry, material and instancing → same program), so the apartment is untouched.
      const sig = o => (o.isInstancedMesh ? 'i' : '') + (o.instanceColor ? 'c' : '') + (o.geometry && o.geometry.attributes.color ? 'v' : '') + (o.isSkinnedMesh ? 's' : '');
      const todo = new Map(), shown = o => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
      apt.group.traverse(o => {
        if (!o.material || !(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const k = mats.map(m => m.uuid).join(',') + '|' + sig(o);
        if (!SPARE.done.has(k) && !todo.has(k)) todo.set(k, o);
      });
      // What the first frame shows comes first; closed-cabinet contents etc. after. Each material is DRAWN once into
      // the 1×1 spare canvas: many drivers (and software GL) only finish a program at its first draw, and the draw
      // also uploads its textures and geometry — all of which the walkthrough then reuses (same GL context).
      const order = [...todo].sort((a, b) => shown(b[1]) - shown(a[1]));
      const gl = r.getContext(), gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
      const A = Math.min(r.capabilities.getMaxAnisotropy ? r.capabilities.getMaxAnisotropy() : 1, isTouchDevice() ? 8 : 16);
      const KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'emissiveMap', 'clearcoatNormalMap'];
      r.setPixelRatio(1); r.setSize(1, 1, false);
      for (const [k, o] of order) {
        await idle(600); if (!live()) return false;
        const t0 = performance.now(), proxy = o.clone(false);
        proxy.frustumCulled = false; proxy.visible = true;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) for (const kk of KEYS) {   // = Walkthrough._polish
          const t = m && m[kk]; if (t && t.isTexture && !(t.isDataTexture && !t.generateMipmaps) && t.anisotropy < A && !t.userData._aniso) { t.userData._aniso = true; t.anisotropy = A; }
        }
        scene.add(proxy);
        try { r.render(scene, cam); } catch (e) { /* optional warm-up */ }
        scene.remove(proxy);
        if (proxy.isInstancedMesh && proxy.dispose) proxy.dispose();
        SPARE.done.add(k);
        // Wait (without blocking) until the GPU has really finished this one before queueing the next: a slow GPU or
        // software GL then never builds up a backlog the walkthrough's first frame would have to wait for.
        if (gl2) {
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
          while (sync && gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED) { await new Promise(res => setTimeout(res, 16)); if (!live()) { gl.deleteSync(sync); return false; } }
          if (sync) gl.deleteSync(sync);
        }
        if (performance.now() - t0 > 1500) { SPARE.slow = true; break; }   // software GL / very slow GPU: stop here
      }
      return true;
    }
  } catch (e) { console.info('[walk] pre-warm skipped:', e && e.message); return false; }
}

// ---------- HUD stylesheet (scoped under .vw) ----------
const CSS = `
.vw{position:absolute;inset:0;overflow:hidden;background:#050505;color:#f3ead7;font-family:"Manrope","Inter Tight","Heebo","Assistant",system-ui,sans-serif;
  -webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;touch-action:pan-x;-webkit-text-size-adjust:100%;
  --g:#c9a45c;--g2:#e6c987;--bg:rgba(8,8,8,.66);--ln:rgba(201,164,92,.40);
  --sl:env(safe-area-inset-left,0px);--sr:env(safe-area-inset-right,0px);--st:env(safe-area-inset-top,0px);--sb:env(safe-area-inset-bottom,0px)}
.vw canvas.vw-gl{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none;cursor:grab}
.vw canvas.vw-gl.drag{cursor:grabbing}.vw canvas.vw-gl.act{cursor:pointer}
.vw-hud{position:absolute;inset:0;pointer-events:none}
.vw-hud>*{pointer-events:auto}
:where(.vw) button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
.vw-panel{background:var(--bg);-webkit-backdrop-filter:blur(12px) saturate(1.2);backdrop-filter:blur(12px) saturate(1.2);border:1px solid var(--ln);border-radius:12px}
.vw-top,.vw-tools,.vw-map,.vw-mapbtn,.vw-pad,.vw-bottom,.vw-lift{transition:opacity .45s ease}
.vw-top{position:absolute;top:calc(10px + var(--st));left:calc(10px + var(--sl));right:calc(10px + var(--sr));display:flex;gap:8px;align-items:flex-start;justify-content:space-between;pointer-events:none}
.vw-top>*{pointer-events:auto}
.vw-title{padding:7px 12px;min-width:0;max-width:min(58%,460px)}
.vw-title .t1{unicode-bidi:plaintext;text-align:start;font-family:"Cormorant Garamond","Bodoni Moda",Georgia,serif;font-size:15px;letter-spacing:.04em;color:var(--g2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vw-title .t2{font-size:11.5px;opacity:.88;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vw-title .t2 b{color:var(--g);font-weight:600}
.vw-actions{display:flex;gap:7px;flex-shrink:0}
.vw-btn{height:34px;padding:0 13px;border-radius:999px;display:inline-flex;align-items:center;gap:7px;font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap;touch-action:manipulation}
.vw-gold{background:linear-gradient(135deg,#e6c987,#b88a3c);color:#111;font-weight:700;box-shadow:0 5px 16px rgba(201,164,92,.22)}
.vw-ghost{background:var(--bg);border:1px solid var(--ln);color:#f3ead7;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}
.vw-ghost:hover{border-color:var(--g)}
.vw-ghost.on{border-color:var(--g);color:var(--g2);background:rgba(201,164,92,.16)}
.vw-price{font-weight:500;opacity:.8;letter-spacing:0;text-transform:none}
.vw-icon{width:34px;padding:0;justify-content:center}
.vw-gear{display:none}
.vw-tools{position:absolute;top:calc(58px + var(--st));right:calc(10px + var(--sr));display:flex;flex-direction:column;gap:7px;align-items:stretch;padding:7px;width:132px}
.vw[dir=rtl] .vw-tools{right:auto;left:calc(10px + var(--sl))}
.vw-seg{display:flex;border:1px solid var(--ln);border-radius:999px;overflow:hidden}
.vw-seg button{flex:1;padding:6px 0;font-size:11px;letter-spacing:.04em;color:#d9ccb0;touch-action:manipulation}
.vw-seg button.on{background:var(--g);color:#111;font-weight:700}
.vw-zoom{direction:ltr;align-items:center}
.vw-zoom button{font-size:15px;line-height:1;padding:4px 0;color:var(--g2)}
.vw-zoom button:active{background:rgba(201,164,92,.25)}
.vw-zoom .zv{flex:1.1;text-align:center;font-size:10.5px;letter-spacing:.04em;color:#e9dfc8;font-variant-numeric:tabular-nums}
.vw-tlabel{text-align:start;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--g);opacity:.9;padding:2px 4px 0}
.vw-styles{display:flex;flex-direction:column;gap:3px}
.vw-styles button{text-align:start;padding:5px 9px;border-radius:8px;font-size:11.5px;border:1px solid transparent;color:#e9dfc8}
.vw-styles button.on{border-color:var(--g);color:var(--g2);background:rgba(201,164,92,.10)}
.vw-prow{display:none}
.vw-bottom{position:absolute;bottom:calc(10px + var(--sb));left:calc(10px + var(--sl));right:calc(10px + var(--sr));display:flex;flex-direction:column;gap:6px;pointer-events:none}
.vw-row{display:flex;gap:5px;overflow-x:auto;scrollbar-width:none;pointer-events:auto;padding:1px;max-width:100%;align-self:center;touch-action:pan-x}
.vw-row::-webkit-scrollbar,.vw-bottom::-webkit-scrollbar{display:none}
.vw-chip{flex-shrink:0;height:30px;padding:0 12px;border-radius:999px;font-size:11.5px;white-space:nowrap;background:var(--bg);border:1px solid var(--ln);
  -webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:#efe5cf;touch-action:pan-x}
.vw-chip:hover{border-color:var(--g)}
.vw-chip.on{background:var(--g);border-color:var(--g);color:#111;font-weight:700}
.vw-chip.tp{border-style:dashed}
.vw-map{position:absolute;inset-inline-start:calc(10px + var(--sl));bottom:calc(88px + var(--sb));padding:5px;border-radius:11px}
.vw-map canvas{display:block;width:170px;height:106px;border-radius:7px;cursor:pointer}
.vw-mapbtn{display:none}
.vw-pad{position:absolute;right:calc(12px + var(--sr));bottom:calc(88px + var(--sb));width:112px;height:112px;display:grid;grid-template:repeat(3,1fr)/repeat(3,1fr);gap:4px;direction:ltr}
.vw[dir=rtl] .vw-pad{right:auto;left:calc(12px + var(--sl))}
.vw-pad button{border-radius:11px;background:var(--bg);border:1px solid var(--ln);color:var(--g2);font-size:15px;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);touch-action:none}
.vw-pad button.on{background:var(--g);color:#111}
.vw-pad .u{grid-area:1/2}.vw-pad .l{grid-area:2/1}.vw-pad .r{grid-area:2/3}.vw-pad .d{grid-area:3/2}
.vw-lift{position:absolute;inset-inline-end:136px;bottom:calc(88px + var(--sb));padding:9px;width:152px;display:none}
.vw-lift.show{display:block}
.vw-lift .hd{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--g);margin-bottom:7px;display:flex;justify-content:space-between;align-items:center}
.vw-lift .ind{font-family:"Cormorant Garamond",Georgia,serif;font-size:19px;color:var(--g2);letter-spacing:0;white-space:nowrap}
.vw-lift .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;direction:ltr}
.vw-lift .grid button{height:29px;border-radius:50%;aspect-ratio:1;border:1px solid var(--ln);font-size:11px;color:#efe5cf;justify-self:center;touch-action:manipulation}
.vw-lift .grid button.on{background:var(--g);color:#111;box-shadow:0 0 12px rgba(230,201,135,.7)}
.vw-lift .grid button.here{border-color:var(--g2);color:var(--g2)}
.vw-toast{position:absolute;top:calc(64px + var(--st));left:50%;transform:translateX(-50%);padding:7px 14px;border-radius:999px;font-size:12px;opacity:0;transition:opacity .3s;pointer-events:none;white-space:nowrap}
.vw-toast.show{opacity:1}
.vw-fade{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none;transition:opacity .28s}
.vw-loading{position:absolute;inset:0;display:flex;flex-direction:column;gap:16px;align-items:center;justify-content:center;background:radial-gradient(ellipse at center,#15120c 0%,#050505 70%);transition:opacity .5s;z-index:5}
.vw-loading.hide{opacity:0;pointer-events:none}
.vw-loading .ring{width:46px;height:46px;border-radius:50%;border:1.5px solid rgba(201,164,92,.25);border-top-color:var(--g);animation:vwspin 1s linear infinite}
.vw-loading .lt{font-family:"Cormorant Garamond",Georgia,serif;font-size:19px;letter-spacing:.08em;color:var(--g2)}
@keyframes vwspin{to{transform:rotate(360deg)}}
.vw-help{position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.55);z-index:4}
.vw-help.show{display:flex}
.vw-help .card{max-width:min(420px,calc(100% - 32px));padding:24px 24px 20px;border-radius:18px;background:rgba(10,10,10,.92);border:1px solid var(--ln)}
.vw-help h3{margin:0 0 14px;font-family:"Cormorant Garamond","Bodoni Moda",Georgia,serif;font-weight:500;font-size:26px;color:var(--g2);letter-spacing:.03em}
.vw-help ul{list-style:none;margin:0 0 18px;padding:0;display:flex;flex-direction:column;gap:10px}
.vw-help li{display:flex;gap:12px;align-items:center;font-size:14px;line-height:1.35}
.vw-help li i{flex:0 0 34px;height:34px;border-radius:50%;border:1px solid var(--ln);display:flex;align-items:center;justify-content:center;font-style:normal;color:var(--g);font-size:14px}
.vw-help .vw-btn{width:100%;justify-content:center;height:40px;font-size:13px}
.vw-help h3,.vw-help li span,.vw-chip,.vw-toast,.vw-styles button,.vw-title .t2,.vw-loading .lt,.vw-prow span{unicode-bidi:plaintext}
.vw-helpbtn{font-size:14px}
.vw.m360 .vw-pad .u,.vw.m360 .vw-pad .d{visibility:hidden}
.vw.riding .vw-pad,.vw.riding .vw-bottom{opacity:.35;pointer-events:none}
@media (max-width:900px){.vw-price{display:none}}

/* ---------- phones (pointer:coarse or < 700px): the 3D view comes first ---------- */
.vw.phone{--bg:rgba(10,9,7,.46);--ln:rgba(201,164,92,.34)}
.vw.phone .vw-top{top:calc(6px + var(--st));left:calc(8px + var(--sl));right:calc(8px + var(--sr));gap:6px;align-items:center}
.vw.phone .vw-title{flex:1 1 auto;max-width:none;padding:5px 11px;border-radius:12px}
.vw.phone .vw-title .brand{display:none}
.vw.phone .vw-title .t1{font-size:13.5px;line-height:1.2}
.vw.phone .vw-title .t2{font-size:10.5px;margin-top:0}
.vw.phone .vw-actions{gap:6px}
.vw.phone .vw-btn{height:38px;padding:0 12px;font-size:10.5px;letter-spacing:.05em}
.vw.phone .vw-gold{box-shadow:0 3px 10px rgba(0,0,0,.35)}
.vw.phone .vw-icon,.vw.phone .vw-exit,.vw.phone .vw-photo{width:38px;padding:0;justify-content:center}
.vw.phone .vw-exit .lbl,.vw.phone .vw-photo .lbl,.vw.phone .vw-price,.vw.phone .vw-helpbtn{display:none}
.vw.phone .vw-gear{display:inline-flex}
.vw.phone .vw-tools{display:none;position:absolute;top:calc(52px + var(--st));right:calc(8px + var(--sr));left:auto;width:212px;padding:10px;gap:9px;border-radius:16px;
  background:rgba(10,9,7,.84);box-shadow:0 14px 40px rgba(0,0,0,.5);transform-origin:top right;animation:vwpop .16s ease-out}
.vw.phone[dir=rtl] .vw-tools{left:calc(8px + var(--sl));right:auto;transform-origin:top left}
.vw.phone .vw-tools.open{display:flex}
@keyframes vwpop{from{opacity:0;transform:scale(.96) translateY(-4px)}to{opacity:1;transform:none}}
.vw.phone .vw-seg button{padding:8px 0;font-size:11.5px}
.vw.phone .vw-zoom button{font-size:17px;padding:5px 0}
.vw.phone .vw-tlabel.st{pointer-events:none}
.vw.phone .vw-tools .vw-styles{display:flex;flex-flow:row wrap;gap:5px}
.vw.phone .vw-styles button{flex:1 1 auto;text-align:center;padding:6px 8px;border-color:var(--ln);border-radius:999px;font-size:11.5px}
.vw.phone .vw-styles button.on{border-color:var(--g)}
.vw.phone .vw-prow{display:flex;align-items:center;gap:9px;padding:7px 4px 1px;border-top:1px solid rgba(201,164,92,.18);font-size:12px;color:#e9dfc8;text-align:start}
.vw.phone .vw-prow i{flex:0 0 22px;height:22px;border-radius:50%;border:1px solid var(--ln);display:flex;align-items:center;justify-content:center;font-style:normal;color:var(--g);font-size:11px}
.vw.phone .vw-bottom{bottom:calc(6px + var(--sb));left:var(--sl);right:var(--sr);flex-direction:row;align-items:center;gap:6px;overflow-x:auto;overflow-y:hidden;
  scrollbar-width:none;padding:1px 8px;pointer-events:auto;touch-action:pan-x;overscroll-behavior-x:contain;
  -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 10px,#000 calc(100% - 10px),transparent 100%);mask-image:linear-gradient(90deg,transparent 0,#000 10px,#000 calc(100% - 10px),transparent 100%)}
.vw.phone .vw-row{overflow:visible;flex-shrink:0;align-self:auto;max-width:none;padding:0;gap:6px}
.vw.phone .vw-tp{padding-inline-start:7px;border-inline-start:1px solid rgba(201,164,92,.3)}
.vw.phone .vw-tp:empty,.vw.phone .vw-rooms:empty{display:none}
.vw.phone .vw-chip{height:32px;padding:0 12px;font-size:11.5px}
.vw.phone .vw-map{bottom:calc(46px + var(--sb));inset-inline-start:calc(8px + var(--sl));padding:3px;border-radius:10px}
.vw.phone .vw-map canvas{width:96px;height:68px;border-radius:7px}
.vw.phone.mapoff .vw-map{display:none}
.vw.phone.mapoff .vw-mapbtn{display:flex;position:absolute;bottom:calc(46px + var(--sb));inset-inline-start:calc(8px + var(--sl));width:38px;height:38px;border-radius:50%;
  align-items:center;justify-content:center;color:var(--g2);padding:0}
.vw.phone .vw-pad{bottom:calc(46px + var(--sb));right:calc(8px + var(--sr));width:118px;height:78px;grid-template:repeat(2,1fr)/repeat(3,1fr);gap:4px}
.vw.phone[dir=rtl] .vw-pad{right:auto;left:calc(8px + var(--sl))}
.vw.phone .vw-pad button{border-radius:10px;font-size:13px}
.vw.phone .vw-pad .d{grid-area:2/2}
.vw.phone.incar .vw-map,.vw.phone.incar .vw-mapbtn{display:none}
.vw.phone .vw-lift{left:calc(8px + var(--sl));right:calc(8px + var(--sr));bottom:calc(46px + var(--sb));width:auto;padding:8px 10px;border-radius:14px}
.vw.phone .vw-lift.show{display:flex;align-items:center;justify-content:center;gap:10px}
.vw.phone .vw-lift .hd{flex-direction:column;align-items:center;justify-content:center;margin:0;min-width:46px;gap:2px;font-size:9px}
.vw.phone .vw-lift .ind{font-size:22px;line-height:1}
.vw.phone .vw-lift .grid{grid-template-columns:repeat(6,40px);gap:6px}
.vw.phone .vw-lift .grid button{width:40px;height:40px;font-size:13px;background:rgba(0,0,0,.25)}
.vw.phone .vw-lift .grid button.on{background:var(--g)}
.vw.phone .vw-toast{top:calc(54px + var(--st));font-size:11.5px}
/* fallback 2D floor grid: hidden by default, opened from the small "Floors" button while in the car */
.vw-floorsbtn{display:none;position:absolute;inset-inline-end:calc(136px + var(--sr));bottom:calc(88px + var(--sb));height:34px;padding:0 12px;border-radius:999px;align-items:center;gap:6px;font-size:11px;letter-spacing:.06em;color:var(--g2);transition:opacity .45s}
.vw.incar .vw-floorsbtn,.vw.riding .vw-floorsbtn{display:inline-flex}
.vw-floorsbtn.on{background:rgba(201,164,92,.22);border-color:var(--g)}
.vw-liftmusic{display:none;position:absolute;inset-inline-end:calc(92px + var(--sr));bottom:calc(88px + var(--sb));width:34px;height:34px;padding:0;border-radius:50%;align-items:center;justify-content:center;color:var(--g2);touch-action:manipulation}
.vw.incar .vw-liftmusic,.vw.riding .vw-liftmusic,.vw.lmusic .vw-liftmusic{display:inline-flex}
.vw-liftmusic .x{display:none}.vw-liftmusic.off{opacity:.7}.vw-liftmusic.off .x{display:inline}
.vw.phone .vw-liftmusic{inset-inline-end:auto;inset-inline-start:calc(116px + var(--sl));bottom:calc(46px + var(--sb));width:36px;height:36px}
.vw.driving .vw-liftmusic,.vw.m360 .vw-liftmusic{display:none!important}
.vw.phone.lmusic:not(.incar):not(.riding) .vw-liftmusic{inset-inline-start:calc(14px + var(--sl));bottom:calc(168px + var(--sb));width:40px;height:40px;opacity:1!important}
.vw-tandem{display:none;position:absolute;inset-inline-start:calc(10px + var(--sl));bottom:calc(214px + var(--sb));align-items:center;gap:7px;padding:6px 10px;border-radius:16px;font:600 11.5px/1.2 Manrope,Heebo,sans-serif;max-width:min(260px,60%);text-align:start;touch-action:manipulation}
.vw-tandem i{flex:none;width:12px;height:12px;border-radius:3px;background:#d9902b;box-shadow:0 0 0 1px rgba(255,255,255,.35)}
.vw-tandem b{flex:none;font-weight:700;color:#f0b25a}
.vw-tandem[aria-pressed=true]{border-color:#d9902b;background:rgba(217,144,43,.22)}
.vw.inpark .vw-tandem{display:inline-flex}
.vw.phone .vw-tandem{bottom:calc(126px + var(--sb));inset-inline-start:calc(8px + var(--sl));font-size:11px;padding:5px 9px}
.vw.phone.mapoff .vw-tandem{bottom:calc(90px + var(--sb))}
.vw.driving .vw-tandem,.vw.m360 .vw-tandem,.vw.riding .vw-tandem,.vw.incar .vw-tandem{display:none!important}
.vw.phone .vw-floorsbtn{inset-inline-end:auto;inset-inline-start:calc(8px + var(--sl));bottom:calc(46px + var(--sb));height:36px}
.vw.phone.incar .vw-lift.show{bottom:calc(88px + var(--sb))}
/* unit card: label + price + reserve chip for the apartment you're in */
.vw-ucard{position:absolute;top:calc(60px + var(--st));left:50%;transform:translate(-50%,-6px);display:flex;align-items:center;gap:12px;padding:8px 8px 8px 14px;border-radius:16px;opacity:0;pointer-events:none;transition:opacity .35s,transform .35s;max-width:calc(100% - 20px)}
.vw[dir=rtl] .vw-ucard{padding:8px 14px 8px 8px}
.vw-ucard.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}
.vw-ucard .ut{min-width:0}
.vw-ucard .u1{font-family:"Cormorant Garamond","Bodoni Moda",Georgia,serif;font-size:15px;color:var(--g2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;unicode-bidi:plaintext;text-align:start}
.vw-ucard .u2{font-size:11.5px;opacity:.9;white-space:nowrap;unicode-bidi:plaintext;text-align:start}
.vw-ucard .u2 b{color:var(--g2);font-weight:600}
.vw-ucard .vw-btn{height:32px;font-size:10.5px;flex-shrink:0}
.vw.phone .vw-ucard{top:calc(52px + var(--st))}
.vw.phone.dim .vw-ucard.show{opacity:.8}
.vw-ucard.show~.vw-toast{top:calc(122px + var(--st))}
@media (min-width:600px){.vw.phone .vw-lift .grid{grid-template-columns:repeat(12,38px)}.vw.phone .vw-lift .grid button{width:38px;height:38px}}
/* auto-fade: the HUD steps back while you look/walk or after a few idle seconds; any tap brings it back */
.vw.phone.dim .vw-top,.vw.phone.dim .vw-map,.vw.phone.dim .vw-mapbtn,.vw.phone.dim .vw-bottom,.vw.phone.dim:not(.padon) .vw-pad{opacity:.15}
.vw.phone.dim.padon .vw-pad{opacity:.55}
.vw.phone.dim.riding .vw-bottom{opacity:.1}
/* view-mode switch: free 3D | photoreal panoramas (always above the pano layer) */
.vw-center{position:absolute;top:calc(54px + var(--st));left:50%;transform:translateX(-50%);display:flex;align-items:flex-start;justify-content:center;gap:8px;z-index:6;max-width:calc(100% - 16px);transition:opacity .45s ease}
.vw-modes,.vw-light{position:relative;display:flex;flex:0 0 auto;padding:3px;gap:2px;border-radius:999px}
.vw-light button{height:28px;padding:0 11px 0 9px;border-radius:999px;display:flex;align-items:center;gap:6px;font-size:11.5px;letter-spacing:.03em;white-space:nowrap;color:#e9dfc8;touch-action:manipulation}
.vw-light button svg{width:15px;height:15px;flex:none;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.vw-light button.on{background:linear-gradient(135deg,#e6c987,#b88a3c);color:#111;font-weight:700}
.vw-light button:hover:not(.on),.vw-modes button:hover:not(.on):not(.off){color:#fff;background:rgba(201,164,92,.14)}
.vw-tools .vw-time{display:none}
.vw-modes button{height:28px;padding:0 13px;border-radius:999px;font-size:11.5px;letter-spacing:.03em;white-space:nowrap;color:#e9dfc8;touch-action:manipulation;unicode-bidi:isolate}
.vw-modes button.on{background:linear-gradient(135deg,#e6c987,#b88a3c);color:#111;font-weight:700}
.vw-modes button.off{opacity:.45;cursor:default}
.vw-modes .soon{position:absolute;top:calc(100% + 7px);inset-inline-end:6px;padding:4px 10px;border-radius:999px;font-size:10.5px;white-space:nowrap;background:rgba(10,9,7,.9);border:1px solid var(--ln);color:var(--g2);opacity:0;transform:translateY(-3px);transition:opacity .25s,transform .25s;pointer-events:none}
.vw-modes .soon.show{opacity:1;transform:none}
.vw-modes[hidden]{display:none!important}
.vw-modes .soon:before{content:"";position:absolute;top:-4px;inset-inline-end:18px;width:7px;height:7px;background:inherit;border-left:1px solid var(--ln);border-top:1px solid var(--ln);transform:rotate(45deg)}
.vw.phone .vw-center{top:calc(50px + var(--st));gap:6px}
.vw.phone .vw-modes button{height:30px;padding:0 12px}
.vw.phone .vw-light button{height:30px;width:34px;padding:0;justify-content:center}
.vw.phone .vw-light button span{display:none}
.vw.phone .vw-tools .vw-time{display:flex}
.vw.phone .vw-time button{display:flex;flex-direction:column;align-items:center;gap:3px;padding:7px 2px 6px;font-size:10.5px;letter-spacing:.02em;line-height:1.1}
.vw-time button svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.vw.phone.dim:not(.pano) .vw-center{opacity:.15}
.vw-toast{top:calc(96px + var(--st))}.vw.phone .vw-toast{top:calc(92px + var(--st))}
.vw-ucard{top:calc(96px + var(--st))}.vw.phone .vw-ucard{top:calc(90px + var(--st))}
.vw-ucard.show~.vw-toast{top:calc(158px + var(--st))}
.vw-pano{position:absolute;inset:0;z-index:3;background:#050505}
.vw-carchip{position:absolute;left:50%;bottom:calc(100px + var(--sb));transform:translateX(-50%);display:none;height:42px;padding:0 18px;font-size:12.5px;z-index:2}
.vw-carchip.show{display:inline-flex;animation:vwpop .35s ease}
.vw-carops{position:absolute;left:50%;bottom:calc(150px + var(--sb));transform:translateX(-50%);display:none;gap:8px;z-index:2}
.vw-carops.show{display:flex;animation:vwpop .35s ease}
.vw-carops button{width:42px;height:42px;padding:0;border-radius:50%;justify-content:center}
.vw.driving .vw-carops{display:none!important}
.vw-sofachip{position:absolute;left:50%;bottom:calc(100px + var(--sb));transform:translateX(-50%);display:none;height:40px;padding:0 16px;font-size:12.5px;z-index:2;gap:8px;align-items:center;unicode-bidi:plaintext}
.vw-sofachip.show{display:inline-flex;animation:vwpop .35s ease}
.vw.driving .vw-sofachip{display:none!important}
@keyframes vwpop{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}
.vw-drive{display:none}
.vw.driving .vw-drive{display:block;position:absolute;inset:0;pointer-events:none}
.vw.driving .vw-drive>*{pointer-events:auto}
.vw.driving :is(.vw-pad,.vw-bottom,.vw-map,.vw-mapbtn,.vw-lift,.vw-floorsbtn,.vw-center,.vw-tools,.vw-ucard,.vw-photo,.vw-helpbtn,.vw-gear,.vw-carchip){display:none!important}
.vw-dtop{position:absolute;top:calc(56px + var(--st));right:calc(10px + var(--sr));display:flex;gap:7px}
.vw[dir=rtl] .vw-dtop{right:auto;left:calc(10px + var(--sl))}
.vw-dtop .vw-ico{width:40px;padding:0;justify-content:center}
.vw-dtop .vw-ico.on{color:#111;background:linear-gradient(180deg,#f0d596,#b88a3c);border-color:transparent}
.vw-dtop [data-k=carsound] .on{display:none}.vw-dtop [data-k=carsound].on .on{display:inline}.vw-dtop [data-k=carsound].on .off{display:none}
.vw-spdo{position:absolute;left:50%;bottom:calc(14px + var(--sb));transform:translateX(-50%);width:124px;height:124px;border-radius:50%;
  background:radial-gradient(circle at 50% 40%,rgba(28,24,17,.92),rgba(6,6,6,.9) 70%);border:1px solid var(--ln);box-shadow:0 8px 28px rgba(0,0,0,.45),inset 0 0 0 4px rgba(201,164,92,.07);direction:ltr}
.vw-spdo svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(135deg)}
.vw-spdo circle{fill:none;stroke-width:4.5;stroke-linecap:round}
.vw-spdo .bg{stroke:rgba(201,164,92,.18);stroke-dasharray:141.4 200}
.vw-spdo .arc{stroke:url(#vwgold);stroke-dasharray:0 200;transition:stroke-dasharray .12s linear}
.vw-spdo.over .arc{stroke:#e0703c}
.vw-spdo .num{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1}
.vw-spdo .num b{font-family:"Cormorant Garamond","Bodoni Moda",Georgia,serif;font-weight:500;font-size:38px;color:var(--g2);font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.vw-spdo .num i{font-style:normal;font-size:9.5px;letter-spacing:.2em;text-transform:uppercase;color:#d9ccb0;margin-top:3px}

.vw-spdo .lim{position:absolute;right:-8px;top:-4px;width:34px;height:34px;border-radius:50%;background:#f5f2ea;border:3.5px solid #c8231e;color:#111;
  font:700 12.5px/27px "Manrope","Inter Tight",Arial,sans-serif;text-align:center;box-shadow:0 3px 10px rgba(0,0,0,.4)}
.vw-steer,.vw-pedals{display:none;touch-action:none;-webkit-user-select:none;user-select:none;direction:ltr}
.vw.phone .vw-steer{display:flex;position:absolute;left:calc(12px + var(--sl));bottom:calc(22px + var(--sb));width:132px;height:62px;border-radius:31px;
  align-items:center;justify-content:space-between;padding:0 12px;background:var(--bg);border:1px solid var(--ln);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:var(--g2);font-size:13px}
.vw-steer .knob{position:absolute;left:50%;top:50%;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#f0d596,#a87c34);box-shadow:0 3px 10px rgba(0,0,0,.45);transition:transform .12s ease}
.vw-steer.on .knob{transition:none}
.vw.phone .vw-pedals{display:flex;position:absolute;right:calc(12px + var(--sr));bottom:calc(18px + var(--sb));gap:9px;align-items:flex-end}
.vw-pedals button{position:relative;border-radius:12px;border:1px solid var(--ln);background:linear-gradient(180deg,rgba(40,36,28,.9),rgba(10,10,10,.9));color:#e9dfc8;touch-action:none;
  display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding:0 0 7px;box-shadow:0 6px 18px rgba(0,0,0,.4)}
.vw-pedals button i{position:absolute;inset:8px 9px 26px;border-radius:7px;background:repeating-linear-gradient(0deg,rgba(201,164,92,.55) 0 3px,transparent 3px 8px)}
.vw-pedals button span{font-size:8.5px;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap;opacity:.85;max-width:100%;overflow:hidden;text-overflow:ellipsis;padding:0 3px}
.vw-pedals .brake{width:66px;height:76px}.vw-pedals .gas{width:56px;height:108px}
.vw-pedals button.on{border-color:var(--g2);background:linear-gradient(180deg,#e6c987,#b88a3c);color:#111}
.vw-pedals button.on i{background:repeating-linear-gradient(0deg,rgba(0,0,0,.35) 0 3px,transparent 3px 8px)}
.vw.phone .vw-spdo{width:104px;height:104px;bottom:calc(16px + var(--sb))}
.vw.phone .vw-spdo .num b{font-size:32px}
.vw-dhint{position:absolute;left:calc(12px + var(--sl));bottom:calc(16px + var(--sb));padding:8px 12px;font-size:11px;letter-spacing:.03em;max-width:min(360px,34%);line-height:1.45;color:#e9dfc8}
.vw.phone .vw-dhint{display:none}
.vw.pano .vw-hud>*:not(.vw-fade):not(.vw-center){display:none!important}
.vw.pano .vw-center{opacity:1!important}
.vw.phone.pano .vw-center{top:calc(64px + var(--st))}
.vw.pano .vw-light{display:none!important}
.vw.pano canvas.vw-gl{visibility:hidden}
.vw-cg{box-sizing:border-box;position:absolute;left:50%;bottom:calc(14px + var(--sb));width:min(380px,calc(100% - 24px));padding:12px 12px 10px;border-radius:16px;
  background:linear-gradient(180deg,rgba(22,19,14,.9),rgba(8,8,8,.9));opacity:0;transform:translate(-50%,10px) scale(.98);transition:opacity .28s ease,transform .28s ease;pointer-events:none;
  box-shadow:0 14px 40px rgba(0,0,0,.5);z-index:3}
.vw-cg.show{opacity:1;transform:translate(-50%,0) scale(1);pointer-events:auto}
.vw-cg:before{content:"";position:absolute;top:-6px;left:50%;width:11px;height:11px;margin-left:-6px;background:#16130e;border-left:1px solid var(--ln);border-top:1px solid var(--ln);transform:rotate(45deg)}
.vw-cg .hd{display:flex;align-items:center;gap:9px}
.vw-cg .av{flex:0 0 34px;height:34px;border-radius:50%;border:1px solid var(--ln);display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 35%,#2a241a,#0b0a08)}
.vw-cg .who{flex:1;min-width:0;text-align:start;line-height:1.2}
.vw-cg .who b{display:block;font-family:"Cormorant Garamond","Bodoni Moda",Georgia,serif;font-weight:600;font-size:16px;color:var(--g2);letter-spacing:.02em}
.vw-cg .who span{font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--g);opacity:.9}
.vw-cg .ib{flex:0 0 32px;height:32px;border-radius:50%;border:1px solid var(--ln);display:flex;align-items:center;justify-content:center;color:var(--g2);font-size:13px}
.vw-cg .ib.on{background:rgba(201,164,92,.18);border-color:var(--g2)}
.vw-cg .msg{margin:9px 2px 10px;font-size:13.5px;line-height:1.5;color:#f3ead7;text-align:start;unicode-bidi:plaintext}
.vw-cg .acts{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.vw-cg .acts button{min-height:40px;padding:6px 10px;border-radius:11px;border:1px solid var(--ln);background:rgba(255,255,255,.03);color:#efe5cf;font-size:12.5px;line-height:1.25;text-align:start;display:flex;align-items:center;gap:7px}
.vw-cg .acts button i{font-style:normal;color:var(--g);flex:0 0 auto;font-size:13px;width:16px;text-align:center}
.vw-cg .acts button small{display:block;font-size:10.5px;opacity:.7}
.vw-cg .acts button.pri{background:linear-gradient(180deg,#e6c987,#b88a3c);color:#16110a;border-color:transparent;font-weight:600}
.vw-cg .acts button.pri i{color:#16110a}
.vw-cg .acts button.wide{grid-column:1/-1;justify-content:center;min-height:34px;background:none;border-color:transparent;color:var(--g2);font-size:12px;letter-spacing:.06em}
.vw-cg .acts.fl{grid-template-columns:repeat(4,1fr)}
.vw-cg .acts.fl button{justify-content:center;font-size:14px;min-height:40px;padding:0;text-align:center}
.vw-cg .acts.fl button.here{border-color:var(--g2);color:var(--g2);opacity:.6;cursor:default}
.vw-cg .acts.fl button.mine{background:rgba(201,164,92,.2);border-color:var(--g2)}
.vw.phone .vw-cg{bottom:calc(10px + var(--sb))}
.vw.riding .vw-cg,.vw.m360 .vw-cg{display:none}
.vw-ic .disp{display:flex;align-items:center;justify-content:center;height:44px;margin:9px 0 5px;border-radius:11px;border:1px solid var(--ln);background:linear-gradient(180deg,#0e1a2b,#1d3350);font:600 25px/1 "Manrope","Inter Tight",Arial,sans-serif;letter-spacing:.2em;color:#fff3dc;direction:ltr;transition:background .3s}
.vw-ic .disp.empty{font-size:12.5px;font-weight:400;letter-spacing:.02em;color:#b9c6d8;direction:inherit;unicode-bidi:plaintext}
.vw-ic .disp.ok{background:linear-gradient(180deg,#0d3323,#23744b)}
.vw-ic .disp.calling{animation:vwicp 1s ease-in-out infinite}
@keyframes vwicp{50%{box-shadow:0 0 0 3px rgba(230,201,135,.35);border-color:var(--g2)}}
.vw-ic .info{min-height:17px;margin:0 2px 7px;font-size:12px;line-height:1.4;color:#d9cdb2;text-align:center;unicode-bidi:plaintext}
.vw-ic .info.ok{color:#9be8bd}.vw-ic .info.err{color:#ff9d8a}
.vw-ic .lst{display:flex;align-items:center;gap:5px;overflow-x:auto;margin:0 0 7px;padding-bottom:2px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.vw-ic .lst::-webkit-scrollbar{display:none}
.vw-ic .lst span{flex:0 0 auto;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--g);padding-inline-end:3px}
.vw-ic .lst button{flex:0 0 auto;min-width:40px;height:26px;padding:0 7px;border-radius:999px;border:1px solid var(--ln);background:rgba(255,255,255,.03);color:#efe5cf;font-size:11.5px}
.vw-ic .lst button.mine{border-color:var(--g2);background:rgba(201,164,92,.2);color:var(--g2)}
.vw-ic .pad{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;direction:ltr;margin-bottom:7px}
.vw-ic .pad button{height:40px;border-radius:11px;border:1px solid var(--ln);background:rgba(255,255,255,.04);color:#fff3dc;font:600 17px/1 "Manrope","Inter Tight",Arial,sans-serif;display:flex;align-items:center;justify-content:center}
.vw-ic .pad button:active{background:rgba(201,164,92,.25)}
.vw-ic .pad button.call{background:linear-gradient(180deg,#e6c987,#b88a3c);color:#16110a;border-color:transparent}
.vw-ic .pad button.del{color:var(--g2)}
/* V22 (v0.7.3) — every control ≥ 40 px on touch screens, nothing cut: the phone HUD's buttons, chips, pad and light
   switch grow to 40 px; the place title wraps instead of "…" (the rows below follow its real height, --vw-toph, set by
   _fitTop); toasts wrap inside the screen; the settings popover lies above the centre row and the TV bar */
.vw.phone .vw-btn{height:40px}
.vw.phone .vw-chip{height:40px}
.vw.phone .vw-light button{height:40px;width:40px}
.vw.phone .vw-modes button{height:40px}
.vw.phone .vw-seg button{min-height:40px}
.vw.phone .vw-styles button{min-height:40px}
.vw.phone .vw-tlabel,.vw.phone .vw-prow{min-height:40px}
.vw.phone .vw-top{align-items:flex-start}
.vw.phone .vw-title .t1,.vw.phone .vw-title .t2{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
.vw.phone .vw-title .t1{font-size:12.5px;line-height:1.15}
.vw.phone .vw-title .t2{font-size:10.5px;line-height:1.2}
.vw.phone .vw-center{top:calc(var(--st) + var(--vw-toph,40px) + 12px)}
.vw.phone.pano .vw-center{top:calc(var(--st) + var(--vw-toph,40px) + 16px)}
.vw.phone .vw-ucard{top:calc(var(--st) + var(--vw-toph,40px) + 64px)}
.vw.phone .vw-toast{top:calc(var(--st) + var(--vw-toph,40px) + 66px)}
.vw-toast{white-space:normal;text-align:center;width:max-content;max-width:calc(100% - 24px - var(--sl) - var(--sr));line-height:1.35;border-radius:16px;box-sizing:border-box}
.vw.phone .vw-tools{z-index:9}
.vw.phone .vw-pad{bottom:calc(56px + var(--sb));width:128px;height:88px}
.vw.phone .vw-map{bottom:calc(56px + var(--sb))}
.vw.phone.mapoff .vw-mapbtn{bottom:calc(56px + var(--sb));width:40px;height:40px}
.vw.phone .vw-floorsbtn{bottom:calc(56px + var(--sb));height:40px}
.vw.phone .vw-liftmusic{bottom:calc(56px + var(--sb));width:40px;height:40px}
.vw.phone .vw-tandem{bottom:calc(150px + var(--sb));min-height:40px}
.vw.phone.mapoff .vw-tandem{bottom:calc(104px + var(--sb))}
.vw.phone .vw-ic .lst button{height:40px}
.vw.phone .vw-ucard .vw-btn{height:40px}
.vw.phone .vw-icon,.vw.phone .vw-exit,.vw.phone .vw-photo{width:40px}
.vw.phone .vw-toast{top:calc(var(--st) + var(--vw-toph,40px) + 116px)}
.vw.phone .vw-lift{z-index:6}
.vw.phone .vw-lift .grid button{width:40px;height:40px}
@media (min-width:600px){.vw.phone .vw-lift .grid{grid-template-columns:repeat(12,40px)}}
.vw.phone .vw-help .card{max-height:calc(100% - 16px - var(--st) - var(--sb));overflow-y:auto;overscroll-behavior:contain}
.vw.phone .vw-tools.open{max-height:calc(100% - 60px - var(--st) - var(--sb));overflow-y:auto;overscroll-behavior:contain}
.vw.phone .vrc-osm-attribution{z-index:2!important;padding:5px 8px!important}
.vw-hud>.vw-pad{pointer-events:none}.vw-pad button{pointer-events:auto}
.vw.phone .vw-tools>*{flex-shrink:0}
@media (max-width:359.98px){.vw.phone .vw-lift .grid{grid-template-columns:repeat(5,40px)}.vw.phone .vw-modes button{padding:0 8px;font-size:11px}.vw.phone .vw-center{gap:4px}}
.vw:not(.phone) .vw-lift{bottom:calc(132px + var(--sb))}
.vw.phone .vw-carchip,.vw.phone .vw-sofachip{bottom:calc(152px + var(--sb));max-width:calc(100% - 16px - var(--sl) - var(--sr))}
.vw.phone .vw-carops{bottom:calc(200px + var(--sb))}
.vw.phone.lmusic:not(.incar):not(.riding) .vw-liftmusic{bottom:calc(200px + var(--sb))}
.vw:not(.osm) .vrc-osm-attribution{display:none!important}
.vw-cg.show{z-index:8}
@media (max-height:560px){.vw-cg.show{max-height:calc(100% - 20px - var(--st) - var(--sb));overflow-y:auto;overscroll-behavior:contain}}
.vw.phone .vw-cg .ib{flex:0 0 40px;width:40px;height:40px}
.vw.phone .vw-cg button.wide{min-height:40px}
.vw:not(.driving) .vrc-osm-attribution{left:auto!important;right:calc(12px + var(--sr))!important;bottom:calc(206px + var(--sb))!important}
.vw.phone:not(.driving) .vrc-osm-attribution{right:calc(8px + var(--sr))!important;bottom:calc(250px + var(--sb))!important}
.vw[dir=rtl]:not(.driving) .vrc-osm-attribution{right:auto!important;left:calc(12px + var(--sl))!important}
.vw[dir=rtl].phone:not(.driving) .vrc-osm-attribution{left:calc(8px + var(--sl))!important}
.vw:not(.phone).driving .vrc-osm-attribution{bottom:calc(4px + var(--sb))!important;right:calc(6px + var(--sr))!important}
`;

export class Walkthrough {
  static get startsFromPano() { return true; }   // enter({ from: <pano-tour state> }) places the camera itself (any state: flat, sample flat, lobby, lift hall)
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.i18n = opts.i18n || null;
    this.styleId = offeredStyle(opts.styleId || lsGet('vrc.style'));          // one of PROJECT.styles (data.js)
    // building finish of the commons: an explicit choice (HUD / opts.finish) or null = follow the apartment style
    { const f = opts.finish || lsGet('vrc.walk.finish'); this.finishId = ['classic', 'grand', 'stone'].includes(f) ? f : null; }
    this.envMode = timeModeOf(opts.timeMode || lsGet(TIME_KEY));              // day | dusk | night — shared with the hero / finder 3D
    this.mode = 'walk';
    this.disposed = false;
    this.unit = null; this.bId = null; this.floor = null;
    this.apt = null; this.aptGroup = null; this.commons = null; this.liftInfos = [];
    this.loaded = new Map();         // unitId → { unit, apt, src, lights, rooms } (≤ MAX_APTS)
    this.solids = []; this.floors = []; this.actions = [];
    this.floorReq = false;           // true once real walkable floors are known → can't walk into the void
    this.player = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, pitch: 0, tYaw: 0, tPitch: 0, eye: EYE };
    this.keys = new Set(); this.pad = { u: 0, d: 0, l: 0, r: 0 };
    this.glide = null; this.riding = false; this.busy = false; this.touched360 = false;
    this.inCar = null; this._lastHud = 0; this._lastMap = 0; this._lastHover = 0;
    this._taps = null; this._pointers = new Map();
    this._ray = new THREE.Raycaster(); this._v1 = new THREE.Vector3(); this._v2 = new THREE.Vector3();
    this._own = [];                 // helper objects we created (disposed by us)
    this._isTouch = isTouchDevice();
    this._zoomS = 1; this._baseTanH = Math.tan(34 * D2R); this._hfov = 70;   // zoom = scale on tan(½·horizontal FOV)
    this._pinch = null; this._phone = null; this._mapOpen = null; this._popOpen = false;
    this._lastAct = performance.now(); this._dim = false; this._suppressTap = 0;
    // a 360° state the viewer left a moment ago (pano-tour.js, "3D live" pressed in the tour opened from the unit sheet)
    try { const L = window.VRC_TOUR_LAST; if (L && L.state && Date.now() - L.t < 30000) this._tourStash = L.state; window.VRC_TOUR_LAST = null; } catch { /* no window */ }

    // DOM
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    this.root = document.createElement('div');
    this.root.className = 'vw';
    const style = document.createElement('style'); style.textContent = CSS; this.root.appendChild(style);
    container.appendChild(this.root);

    // renderer / scene / camera
    // A renderer pre-warmed in idle time (prewarmWalk) already holds this apartment's compiled shader programs.
    const spare = SPARE; SPARE = null; cancelPrewarm();
    this.renderer = spare ? spare.renderer : makeRenderer();
    this._spareEnv = spare ? spare.roomEnv : null;
    // V11: adaptive resolution (dynres.js) — phones start at 1.5 and climb to the 1.75 cap only while frames stay fast
    this._dyn = createDynRes(this.renderer, { max: Math.min(window.devicePixelRatio || 1, MAX_DPR), min: 0.8, start: ratioCap(MAX_DPR, 1.5) });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = false;
    // Sharper floors/walls at grazing angles; phones get a lighter 8× cap.
    this._aniso = Math.min(this.renderer.capabilities.getMaxAnisotropy ? this.renderer.capabilities.getMaxAnisotropy() : 1, isTouchDevice() ? 8 : 16);
    this.canvas = this.renderer.domElement; this.canvas.className = 'vw-gl'; this.canvas.tabIndex = 0;
    this.root.appendChild(this.canvas);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.08, 6000);   // near 8 cm: 60 % more depth precision than 5 cm (no far-wall z-fight)
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.clock = new THREE.Clock();

    this._buildHud();
    this._bind();
    this._resize();
    try { Promise.resolve(window.VRC && window.VRC.photoTourReady).then(() => { if (!this.disposed) { this._modesKey = null; this._renderModes(); } }, () => {}); } catch { /* no tour */ }
    this._ready = this._init();
    this._loop = this._loop.bind(this);
    this._raf = requestAnimationFrame(this._loop);
  }

  // ======================= i18n =======================
  t(key, fb) {
    let s;
    try { s = this.i18n && typeof this.i18n.t === 'function' ? this.i18n.t(key) : undefined; } catch { s = undefined; }
    if (typeof s !== 'string' || !s || s === key) { const l2 = String(this.lang).slice(0, 2), loc = LOCAL[l2], lc = LOCAL_CAR[l2]; s = (loc && loc[key]) ?? (lc && lc[key]) ?? (I18N[l2] && I18N[l2][key]) ?? fb ?? EN[key] ?? LOCAL.en[key] ?? key.split('.').pop(); }
    return s;
  }
  get dir() { const d = this.i18n && this.i18n.dir; const v = typeof d === 'function' ? d() : d; return v === 'rtl' ? 'rtl' : v === 'ltr' ? 'ltr' : (document.documentElement.dir || 'ltr'); }
  get lang() { const l = this.i18n && this.i18n.lang; return (typeof l === 'function' ? l() : l) || document.documentElement.lang || 'en'; }

  // ======================= init =======================
  async _init() {
    mark('init');
    this.mods = this.opts.modules ? await loadModules(this.opts.modules) : await preloadWalkModules();
    mark('modules');
    if (this.disposed) return;
    const M = this.mods;
    this.styles = offeredList((M.materials && Array.isArray(M.materials.STYLES) && M.materials.STYLES.length) ? M.materials.STYLES : FALLBACK_STYLES);
    if (!this.styles.some(s => s.id === this.styleId)) this.styleId = this.styles[0].id;

    // Interior image-based lighting (RoomEnvironment), swapped with the sky env on outdoor spots.
    try { this.roomEnv = this._spareEnv || roomEnvFor(this.renderer); } catch (e) { console.warn('[walk] RoomEnvironment failed', e); this.roomEnv = null; }
    this._spareEnv = null;
    this._roomEnvs = new Map(this.roomEnv ? [[1, this.roomEnv]] : []);     // ambient level → room IBL (see _roomEnvOf)
    this.roomEnv = this._roomEnvOf(this.envMode);

    // First-frame state = final state for the shaders: fog type + the full light set (ghosts stand in for the lights
    // of the environment, the commons rig and the car headlights until those stream in; see _streamWorld).
    this.scene.fog = FOG_PLACEHOLDER();
    this.scene.background = new THREE.Color(0x0b0d14);
    this._ghosts = makeGhosts(); for (const g of this._ghosts) this.scene.add(g);
    this._lightPool = [];
    for (let i = 0; i < LIGHT_SLOTS; i++) { const l = new THREE.PointLight(0xffe2b8, 0, 7.5, 1.6); l.name = 'walk-apt-light'; this.scene.add(l); this._lightPool.push(l); }
    // V11: one point light kept for the game's police light bar (police.js moves it to the flashing car nearest the visitor);
    // without it every patrol car brought a light of its own and each one recompiled every shader program of the scene
    this._polLight = new THREE.PointLight(0x3060ff, 0, 26, 1.8); this._polLight.name = 'walk-police-light'; this.scene.add(this._polLight);
    this.skyEnv = null;
    // Building wrappers: commons groups (building-local) live inside these.
    this.bWrap = {};
    for (const [id, b] of Object.entries(BUILDINGS)) {
      const g = new THREE.Group(); g.name = 'walk-bldg-' + id; g.position.set(b.origin[0], 0, b.origin[1]); g.rotation.y = b.rotY;
      this.scene.add(g); this.bWrap[id] = g;
    }
    this._renderStyles(); this._renderTime();
  }

  // Sky, light, fog and neighbourhood (environment.js). Streamed in after the first apartment frame.
  _initEnv() {
    const M = this.mods;
    if (M.environment && M.environment.createEnvironment) {
      try {
        this.env = M.environment.createEnvironment(this.scene, this.renderer, { mode: this.envMode });
        if (this.env && this.env.group && !this.env.group.parent) this.scene.add(this.env.group);
      } catch (e) { console.warn('[walk] createEnvironment threw', e); this.env = null; }
    }
    if (!this.env) this._fallbackEnv();
    this.skyEnv = (!this._isRoomEnv(this.scene.environment) && this.scene.environment) || this.skyEnv || null;
    this._syncEnvMap();
  }
  // The complex's facades (exterior.js). Streamed in after the environment.
  _initComplex() {
    const M = this.mods;
    if (M.exterior && M.exterior.createComplex) {
      try {
        this.complex = M.exterior.createComplex({});
        if (this.complex && this.complex.group && !this.complex.group.parent) this.scene.add(this.complex.group);
      } catch (e) { console.warn('[walk] createComplex threw', e); this.complex = null; }
    }
    this._hideFloorsForWalker(true);
  }
  // Swap ghost lights for the real ones that have arrived (keeps every light-type count constant).
  // V11: both ways — a real light that goes away (the police of the game, a streamed group) gets its ghost back, so the
  // light count, and with it every compiled shader program, stays the same for the whole visit.
  _reconcileGhosts() {
    const G = this._ghosts; if (!G) return;
    const real = {};
    this.scene.traverseVisible(o => { if (o.isLight && !o.userData._ghost) real[o.type] = (real[o.type] || 0) + 1; });
    const have = {}; for (const g of G) have[g.userData._ghost] = (have[g.userData._ghost] || 0) + 1;
    for (const type of Object.keys(GHOSTS)) {
      let extra = (have[type] || 0) - Math.max(0, (LIGHT_TOTALS[type] || 0) - (real[type] || 0));
      for (let i = G.length - 1; i >= 0 && extra > 0; i--) if (G[i].userData._ghost === type) { this.scene.remove(G[i]); G.splice(i, 1); extra--; }
      for (; extra < 0 && (have[type] || 0) < GHOSTS[type]; extra++) { const l = new THREE[type](); l.intensity = 0; l.name = 'walk-ghost-light'; l.userData._ghost = type; this.scene.add(l); G.push(l); have[type] = (have[type] || 0) + 1; }
    }
  }
  // After the first frame: corridor & lifts → environment → exterior → cars, one per frame, so the view stays live.
  _streamWorld() {
    if (this._worldP) return this._worldP;
    const next = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    const steps = [
      async () => { if (!this.commons && this.unit) await this._setFloor(this.unit.building, this.floor != null ? this.floor : this.unit.floor); },
      () => { this._initEnv(); return this._bgCompile(this.env && this.env.group); },
      () => { this._initComplex(); return this._bgCompile(this.complex && this.complex.group); },
      () => { this._initOutdoor(); this._initCars(); if (this.commons) this._adoptParking(this.commons); return this._bgCompile(this.fleet && this.fleet.group); },
    ];
    this._worldP = (async () => {
      await next(); await new Promise(r => setTimeout(r, 450));    // let the page's reveal (fade of the still) finish first
      for (const step of steps) {
        await next(); if (this.disposed) return;
        try { await step(); } catch (e) { console.warn('[walk] stream step failed', e); }
        mark('stream-' + steps.indexOf(step));
        if (this.disposed) return;
        this._reconcileGhosts();
      }
      this._worldReady = true; mark('world');
      // other designs' textures: generated off the main thread into IndexedDB only (no memory held), so a design
      // switch just decodes them (desktop: phones keep their CPU for the 3D)
      const Mm = this.mods.materials;
      if (!this._isTouch && Mm && Mm.prewarmTextures) for (const st of this.styles) if (st.id !== this.styleId) Mm.prewarmTextures(st.id, { cacheOnly: true });
    })();
    return this._worldP;
  }
  // V11: a streamed-in group stays hidden while its shader programs link in the background (KHR_parallel_shader_compile),
  // so the next frame does not compile them synchronously (a 0.5–3 s freeze on phones). Without the extension: no-op.
  async _bgCompile(obj) {
    if (!obj || !this.renderer.compileAsync) return;
    if (this._gtBoot) return;                                 // v0.16.1: GT start — compiled once, in the drive variant (drive.js _gfxWarm)
    if (this._par == null) { try { this._par = !!this.renderer.getContext().getExtension('KHR_parallel_shader_compile'); } catch { this._par = false; } }
    if (!this._par) {
      // v0.16.1: no parallel compile (iOS Safari): link the group's programs in ~25 ms slices while it is hidden, instead of all
      // at once in the frame it first shows up in
      const v = obj.visible; obj.visible = false;
      try { await warmList(this.renderer, this.scene, this.camera, warmCollect(obj), { slice: 25, par: false, cancelled: () => this.disposed }); } catch { /* render compiles */ }
      if (!this.disposed) obj.visible = v;
      return;
    }
    const v = obj.visible; obj.visible = false;
    try { await Promise.race([this.renderer.compileAsync(obj, this.camera, this.scene), new Promise(r => setTimeout(r, 8000))]); } catch { /* render compiles */ }
    if (!this.disposed) obj.visible = v;
  }
  // Textures for the current design (from the worker / IndexedDB); no-op when already there or unsupported.
  async _texReady(styleId = this.styleId) {
    const Mm = this.mods && this.mods.materials;
    if (Mm && Mm.prewarmTextures) { try { await Mm.prewarmTextures(styleId); } catch { /* generate inline */ } }
  }
  // Compile what the camera needs and draw one frame before the veil lifts.
  async _firstFrame() {
    this._reconcileGhosts();
    this._syncCamera();
    if (this._gtBoot) return;                                 // v0.16.1: GT start draws nothing until the car is ready (page veil up)
    // With KHR_parallel_shader_compile the programs link in the background (the still keeps animating); without it
    // a plain render compiles only what the camera sees, which is less work than compiling the whole apartment.
    let par = false; try { par = !!this.renderer.getContext().getExtension('KHR_parallel_shader_compile'); } catch { /* */ }
    try { if (par && this.renderer.compileAsync) await this.renderer.compileAsync(this.scene, this.camera); } catch (e) { /* render compiles */ }
    mark('compiled');
    if (this.disposed) return;
    try { this.renderer.render(this.scene, this.camera); } catch (e) { console.warn(e); }
    await new Promise(r => requestAnimationFrame(() => r()));
  }

  _fallbackEnv() {
    const g = new THREE.Group(); g.name = 'walk-fallback-env';
    const hemi = new THREE.HemisphereLight(0xfff4e0, 0x404848, 1.1);
    const sun = new THREE.DirectionalLight(0xfff0dd, 1.5); sun.position.set(100, 200, 80);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), new THREE.MeshStandardMaterial({ color: 0x3d4a38, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.05;
    g.add(hemi, sun, ground); this.scene.add(g); this._own.push(g);
    const skies = { day: 0x9cc4e8, dusk: 0x5a4c66, night: 0x0a0e1a };
    const setMode = m => { this.scene.background = new THREE.Color(skies[m] || skies.dusk); hemi.intensity = m === 'night' ? 0.25 : m === 'dusk' ? 0.7 : 1.2; sun.intensity = m === 'day' ? 2 : m === 'dusk' ? 0.6 : 0; };
    setMode(this.envMode);
    this.env = { group: g, sun, setMode, update() {}, dispose() {}, _fallback: true };
  }

  // ======================= public API =======================
  async enter({ unitId, start = 'apartment', mode = 'walk', from = null } = {}) {
    const token = (this._enterToken = (this._enterToken || 0) + 1);
    this._showLoading(true);
    await this._ready;
    if (this.disposed || token !== this._enterToken) return;
    const unit = unitById(unitId) || this.unit || UNITS.find(u => u.walk && u.building === DEFAULT_SEL.b && u.floor === DEFAULT_SEL.f) || UNITS.find(u => u.walk) || UNITS[0];
    if (!unit) throw new Error('[walk] no units in data.js');
    const gt = start === 'gt'; if (gt) start = 'outside';             // V18: GT VILNYI — the game starts in a car in the city (see _gtStart)
    this._gtBoot = gt;                                                // v0.16.1: no frames (and no screen-variant compiles) behind the page veil
    if (!['apartment', 'balcony', 'corridor', 'lobby', 'parking', 'entrance', 'outside'].includes(start)) start = 'apartment';
    if (gt && unit !== this.unit && !this.apt) {
      // v0.16.1: GT VILNYI starts in a car in the city — the tour flat (≈ 1 s of main-thread work on a phone, its generated
      // textures and ≈ 40 shader programs) is built when the visitor first gets out of the car (_ensureInterior); the tower
      // floor + car park stay in the start (the car can drive down the ramps)
      this.unit = unit; this.bId = unit.building; this._aptLater = true;
      this._hideUnitCard();
    } else if (unit !== this.unit || !this.apt) {
      this.unit = unit; this.bId = unit.building;
      this._hideUnitCard();
      await this._texReady(); mark('textures');
      if (this.disposed || token !== this._enterToken) return;
      await this._buildApartment(); mark('apartment');
      if (this.disposed || token !== this._enterToken) return;
    } else this._sofaReset();                              // (V5-sofa) the same flat entered again: its opening state
    this._updateTitle();
    this._renderRooms();
    this.mode = mode === '360' ? '360' : 'walk';
    // Streaming: inside the apartment the corridor/lifts are not needed for the first frame (they follow right after).
    const aptFirst = !this._worldP && !['lobby', 'corridor', 'parking', 'entrance', 'outside'].includes(start);
    // Coming from the 360° tour (opened from the unit sheet, then "3D live"): the viewer's last state — handed over by
    // the page (`from`) and, in full, left by the viewer itself (window.VRC_TOUR_LAST, picked up in the constructor):
    // the same place, view direction; a sample layout → the same kind of room, view relative to the window wall.
    let src = this._tourStash && (!this._tourStash.unitId || this._tourStash.unitId === this.unit.id) ? this._tourStash : null;
    this._tourStash = null;
    if (!src && from && typeof from === 'object' && (!from.unitId || from.unitId === this.unit.id)) src = from;
    if (src && (src.frame === 'building' ? isFinite(src.x) && isFinite(src.z) : isFinite(src.u) && isFinite(src.v))) {
      if (aptFirst && src.frame !== 'building') { this.floor = this.unit.floor; this.bId = this.unit.building; }
      let how = 'place';
      try { how = await this._arriveFromTour(src, null); } catch (e) { console.warn('[walk] 360° hand-over', e); await this._goto(start, { instant: true, skipFloor: aptFirst }); }
      this._tourArrived = performance.now();
      { const P = this.player, uv = this._unitUV(P.pos), [lx, lz] = worldToLocal(this.bId, P.pos.x, P.pos.z);
        this._tourLog = { open: null, close: { how, scene: src.scene || (src.frame === 'building' ? 'commons' : 'apt'), pointId: src.pointId, yawPano: src.yaw, yawLive: P.yaw,
          dist: src.frame === 'building' ? +Math.hypot(lx - src.x, lz - src.z).toFixed(3) : uv && how === 'exact' ? +Math.hypot(uv.u - src.u, uv.v - src.v).toFixed(3) : null } }; }
      this.player.eye = this.mode === '360' ? EYE_360 : EYE;
      this._updateHud(true);
    } else await this._goto(start, { instant: true, skipFloor: aptFirst });
    if (this.disposed || token !== this._enterToken) return;
    this._applyMode();
    await this._firstFrame(); mark('first-frame');
    if (this.disposed || token !== this._enterToken) return;
    this._showLoading(false);
    this._streamWorld();
    this.canvas.focus({ preventScroll: true });
    if (gt) { let ok = false; try { ok = await this._gtStart(); } catch (e) { console.warn('[walk] GT VILNYI start', e); } finally { this._gtBoot = false; } if (!ok) console.warn('[walk] GT VILNYI: no car could be placed'); return; }
    if (!lsGet('vrc.walk.help')) this._showHelp(true);
    setTimeout(() => { if (!this.disposed) this._tourLoad(); }, 500);       // 360° manifest → the "3D live / 360° real" pill
  }

  async setStyle(styleId) {
    if (styleId && !(this.styles || offeredList(FALLBACK_STYLES)).some(s => s.id === styleId)) styleId = offeredStyle(styleId);
    if (!styleId || styleId === this.styleId && this.apt) { this._renderStyles(); return; }
    this.styleId = styleId;
    lsSet('vrc.style', styleId);
    try { this.opts.onStyle && this.opts.onStyle(styleId); } catch (e) { console.warn(e); }
    this._renderStyles();
    if (!this.unit) return;
    await this._ready;
    this._toast(this._styleName(styleId));
    await this._texReady(styleId);
    if (this.disposed || this.styleId !== styleId) return;
    await this._buildApartment();       // player state untouched → camera keeps its place
    this._renderRooms(); this._renderFinish();
    if (!this.finishId) this._reskinCommons();
    this._updateHud(true);
    if (this.mode === 'walk') this._depenetrate(4);
  }

  get finishList() {
    const L = this.mods && this.mods.commons && this.mods.commons.COMMON_FINISHES;
    return Array.isArray(L) && L.length ? L.map(f => f.id) : ['classic', 'grand', 'stone'];
  }
  _finish() {
    if (this.finishId && this.finishList.includes(this.finishId)) return this.finishId;
    const fn = this.mods && this.mods.commons && this.mods.commons.finishForStyle;
    const f = typeof fn === 'function' ? fn(this.styleId) : 'classic';
    return this.finishList.includes(f) ? f : 'classic';
  }
  /** Switch the building finish (lobbies, corridors, lifts, parking lobbies) and rebuild the current floor in place. */
  async setFinish(id) {
    if (!this.finishList.includes(id)) return;
    const before = this._finish();
    this.finishId = id; lsSet('vrc.walk.finish', id);
    this._renderFinish();
    if (id === before) return;
    this._toast(this.t('walk.finish.' + id));
    await this._reskinCommons();
  }
  async _reskinCommons() {
    const c = this.commons;
    // while riding / driving the next floor build picks the new finish up
    if (!c || this.riding || this.drive || this.disposed || c.finish === this._finish()) return;
    const tok = (this._reskinTok = (this._reskinTok || 0) + 1);
    const inCar = this._carOf(this.player.pos);
    let nc = null;
    try { nc = await this._buildCommons(c.bId, c.floor); } catch (e) { console.warn('[walk] finish rebuild', e); return; }
    if (this.disposed || tok !== this._reskinTok || this.commons !== c || this.riding || this.drive) { this._disposeCommons(nc); return; }
    if (this._cgOpen) this._cgClose();
    this._disposeCommons();
    this._activateCommons(nc);
    if (inCar) {
      const tw = this.liftInfos.find(i => i.bId === inCar.bId && i.core === inCar.core && i.doorIndex === inCar.doorIndex);
      if (tw) { tw.lift.car.visible = true; this._occupy(tw); try { tw.lift.open(); } catch (e) { console.warn(e); } }
    }
    this._hideFloorsForWalker(true);
    this._renderLiftPanel(); this._updateHud(true);
  }

  /** Day / dusk / night, live (no reload): sky, sun and fog (environment.js), the apartment lamps and the room's ambient
   *  light (_applyLamps), exposure. The choice is remembered ('vrc.time') and shared with the hero / finder 3D and 360°. */
  setTimeMode(mode, { save = true } = {}) {
    mode = timeModeOf(mode);
    const changed = mode !== this.envMode;
    this.envMode = mode;
    if (save) lsSet(TIME_KEY, mode);
    if (!this._culled) try { this.env && this.env.setMode(mode); } catch (e) { console.warn(e); }   // culled (deep in the car park): applied on the way out
    if (this._gfx) try { this._gfx.setMode(mode); } catch (e) { console.warn(e); }   // V28: colour grade / bloom / wet roads of the drive world
    if (this.scene.environment && !this._isRoomEnv(this.scene.environment)) this.skyEnv = this.scene.environment;
    this.roomEnv = this._roomEnvOf(mode);
    this._syncEnvMap();
    this._applyLamps(true);
    this._lastPlace = null; this._updateHud(true);          // exposure of the place in the new light
    this._renderTime();
    if (changed) { try { this.opts.onTimeMode && this.opts.onTimeMode(mode); } catch (e) { console.warn(e); } }
  }
  // Interior light by time of day. The apartment's lamps (the fixed pool of point lights) are the evening light: full at
  // night, nearly full at dusk, a faint fill by day, when daylight (sun + sky through the glazing, and a bright room
  // ambient) carries the room. The ambient image light of the rooms follows the same way: bright by day, low at night,
  // so a night room is lit by its lamps and not by a grey wash.
  _lampK() { return LAMP_K[this.envMode] ?? 1; }
  // The rooms' image-based light for a mode: the RoomEnvironment map at that mode's ambient level (made once per level).
  _roomEnvOf(mode) {
    const M = this._roomEnvs; if (!M || !M.size) return this.roomEnv || null;
    const k = ROOM_AMBIENT[mode] ?? 1;
    if (!M.has(k)) { try { M.set(k, roomEnvFor(this.renderer, k)); } catch (e) { console.warn('[walk] room ambient', e); return M.get(1) || this.roomEnv; } }
    return M.get(k);
  }
  _isRoomEnv(tex) { if (!tex) return false; if (tex === this.roomEnv) return true; if (this._roomEnvs) for (const v of this._roomEnvs.values()) if (v === tex) return true; return false; }
  _applyLamps(animate) {
    const pool = this._lightPool; if (!pool) return;
    const k = this._lampK(), token = (this._lightTok = (this._lightTok || 0) + 1);
    const from = pool.map(l => l.intensity), to = pool.map(l => (l.userData.base || 0) * k);
    pool.forEach((l, i) => { l.userData.to = to[i]; });
    if (!animate) { pool.forEach((l, i) => { l.intensity = to[i]; }); return; }
    tween(420, q => { if (token === this._lightTok) pool.forEach((l, i) => { l.intensity = from[i] + (to[i] - from[i]) * q; }); });
  }

  /** Capture the current view as a high-res PNG data URL → opts.onPhoto(dataUrl), else download it. */
  takePhoto(scale = 2.5) {
    if (this.disposed) return null;
    const r = this.renderer, prev = r.getPixelRatio();
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    // cap the long side at ~4096 px to stay within mobile GPU limits
    const pr = Math.max(prev, Math.min(scale, 4096 / Math.max(w, h)));
    let url = null;
    try {
      r.setPixelRatio(pr); r.setSize(w, h, false);
      r.render(this.scene, this.camera);
      url = this.canvas.toDataURL('image/png');   // same task as render → drawing buffer still valid
    } catch (e) { console.warn('[walk] photo failed', e); }
    finally { r.setPixelRatio(prev); r.setSize(w, h, false); r.render(this.scene, this.camera); }
    if (!url) return null;
    this.el.fade.style.transition = 'none'; this.el.fade.style.background = '#fff'; this.el.fade.style.opacity = '0.7';
    requestAnimationFrame(() => { this.el.fade.style.transition = ''; this.el.fade.style.opacity = '0'; setTimeout(() => { this.el.fade.style.background = ''; }, 320); });
    this._toast(this.t('walk.photoSaved'));
    if (typeof this.opts.onPhoto === 'function') { try { this.opts.onPhoto(url); } catch (e) { console.warn(e); } }
    else {
      const a = document.createElement('a'); a.href = url;
      a.download = `VILNYI-UZHHOROD-${this.unit ? this.unit.id : 'view'}.png`;
      document.body.appendChild(a); a.click(); a.remove();
    }
    return url;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this._warmer) { try { this._warmer.dispose(); } catch { /* */ } this._warmer = null; }   // v0.16.1
    if (this._lm) { try { this._lm.dispose(); } catch { /* */ } this._lm = null; }   // V10-lift music
    if (this._home) { try { this._home.dispose(); } catch { /* */ } this._home = null; }   // V18: the flat's radio / TV
    try { if (this._cgSpoke && typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* optional */ }
    cancelAnimationFrame(this._raf);
    if (this._pano) {
      const p = this._pano; this._pano = null;
      try { const h = p.handle; h && (h.close || h.dispose || h.destroy) && (h.close || h.dispose || h.destroy).call(h); } catch (e) { console.warn(e); }
      p.host.remove();
    }
    clearTimeout(this._soonT);
    this._unbind();
    const safe = f => { try { f(); } catch (e) { console.warn('[walk] dispose', e); } };
    safe(() => { this._carSoundsStop(); if (this._radio) this._radio.dispose(); this._radio = undefined; if (this.drive) this._mirrorDispose(this.drive); this._driveDispose(); });   // V6-cars: engine / horn / radio / mirror target
    safe(() => this._gameDispose());                                   // V9: people / police / their audio
    safe(() => this.fleet && this.fleet.dispose());
    safe(() => this.outdoorPoles && this.outdoorPoles.dispose());
    safe(() => this.outdoor && this.outdoor.dispose());
    safe(() => this._disposeCommons());
    safe(() => this._disposeApartment());
    safe(() => this.complex && this.complex.dispose && this.complex.dispose());
    safe(() => this.env && this.env.dispose && this.env.dispose());
    safe(() => { if (this._roomEnvs) for (const v of this._roomEnvs.values()) v.dispose(); else if (this.roomEnv) this.roomEnv.dispose(); });
    safe(() => { for (const o of this._own) disposeTree(o); this._own = []; });
    safe(() => disposeTree(this.scene));   // sweep anything left (textures of shared caches are re-uploaded if reused)
    safe(() => { this.scene.environment = null; this.scene.background = null; this.scene.clear(); });
    // V11 (leak fix): shared module-level geometries / materials (the intercom monitor kit) kept a 'dispose' listener and a
    // buffer entry of this renderer, which held the GL context → canvas → the whole closed walkthrough (≈ 7 MB per visit).
    // Disposing them drops both (a later walkthrough re-uploads them); the canvas is also detached from the HUD tree.
    safe(() => { for (const k of Object.keys(MON)) { const v = MON[k]; if (v && v.dispose) v.dispose(); if (v && v.map) v.map.dispose(); delete MON[k]; } });
    safe(() => { this.renderer.dispose(); this.renderer.forceContextLoss(); });
    safe(() => { this.canvas && this.canvas.remove(); });
    this.root.remove();
    this.solids = this.floors = this.actions = [];
  }

  // ======================= building the world =======================
  // (Re)build the current unit (enter / design switch). Other loaded apartments are dropped; their corridor doors return.
  async _buildApartment() {
    const unit = this.unit;
    const prev = this.loaded.get(unit.id);
    const wasOpen = !!(prev && prev.apt.doorLeaf && prev.apt.doorLeaf.userData._open);
    const bdOpen = new Map();     // balcony doors that were open (a style change keeps them open): id → auto-opened?
    if (prev) for (const d of prev.apt.balconyDoors || []) if (d.open) bdOpen.set(d.id, this._bdS(d).auto);
    this._disposeApartment();
    const sbKeep = prev && prev.apt.sofaBed && prev._sbIntro === 'done' ? { open: !!prev.apt.sofaBed.open } : null;   // (V5-sofa)
    const e = this._loadApt(unit);
    if (sbKeep) this._sofaInit(e, sbKeep);
    this._setCurrent(e, { quiet: true });
    if (wasOpen && e.apt.doorLeaf) this._toggleDoor(e.apt.doorLeaf, true);
    for (const d of e.apt.balconyDoors || []) if (bdOpen.has(d.id) && typeof d.toggle === 'function') {
      try { d.toggle(true, { instant: true }); this._bdS(d).auto = bdOpen.get(d.id); this._bdCurtains(e, d, true); } catch (err) { console.warn('[walk] balcony door', err); }
    }
  }

  // Build + place one apartment (sync, ~30–110 ms). Registered under its own collider source 'apt:<id>'.
  _loadApt(unit) {
    const M = this.mods;
    let apt = null;
    const t0 = performance.now();
    const pre = PREBUILT.get(unit.id + '|' + this.styleId);          // built (and its shaders compiled) during pre-warm
    if (pre) { PREBUILT.delete(unit.id + '|' + this.styleId); apt = pre; }
    else if (unit.walk !== false && M.apartment && M.apartment.buildApartment) {   // walk:false → no fitted 3D box: the fallback volume
      try { apt = M.apartment.buildApartment(unit, this.styleId, {}); } catch (e) { console.warn('[walk] buildApartment threw', e); }
    }
    if (!apt || !apt.group) apt = this._fallbackApartment(unit);
    this._polish(apt.group);
    const [wx, wz] = unitToWorld(unit, 0, 0), uY = floorY(unit.building, unit.floor), uH = floorH(unit.building, unit.floor);
    apt.group.position.set(wx, uY, wz);
    apt.group.rotation.y = unitYaw(unit) + BUILDINGS[unit.building].rotY;
    this.scene.add(apt.group);
    apt.group.updateMatrixWorld(true);
    // Lights: lift them out of the group into specs; the fixed light pool serves the apartment you're in.
    const specs = [];
    for (const l of apt.lights || []) {
      if (!l || !l.isLight) continue;
      if (!l.parent) apt.group.add(l);
      l.updateMatrixWorld(true);
      // Exposure balance: a point light 40 cm under the ceiling burns a white hotspot onto it. Hang it lower
      // (at ~1.75 m) and trim it so the floor keeps its level — the ceiling then reads as a soft, even wash.
      const pos = l.getWorldPosition(new THREE.Vector3());
      const hh = ((pos.y - uY) % uH + uH) % uH;
      const drop = hh > 1.9 ? Math.min(0.55, hh - 1.75) : 0;
      pos.y -= drop;
      specs.push({ pos, color: l.color.clone(), intensity: l.intensity * (drop ? 0.74 : 1), distance: l.distance, decay: l.decay, room: l.userData.room || null, off: false });
      l.parent.remove(l);
    }
    if (!apt.doorLeaf) apt.group.traverse(o => { if (!apt.doorLeaf && o.userData && o.userData.action && o.userData.action.type === 'aptDoor') apt.doorLeaf = o; });
    const e = { unit, apt, src: 'apt:' + unit.id, lights: specs, rooms: null, ms: performance.now() - t0, fallback: !!apt._fallback };
    this.loaded.set(unit.id, e);
    this._register(apt.group, e.src);
    this._addMonitor(e);
    this._sofaInit(e);                                     // (V5-sofa) a one-room flat is entered with the bed open
    if (this.commons) this._hideDuplicateDoor();
    return e;
  }

  // Make a loaded apartment the "current" one: HUD title, rooms, minimap, Reserve and the light pool follow it.
  _setCurrent(e, { quiet = false } = {}) {
    if (!e) return;
    const changed = this.unit !== e.unit || this.apt !== e.apt;
    this.unit = e.unit; this.apt = e.apt; this.aptGroup = e.apt.group;
    if (!e.rooms) e.rooms = this._normalizeRooms(e.apt.rooms || []);
    this.rooms = e.rooms;
    this._assignLights(e);
    this._renderModes();
    this._updateTitle(); this._renderRooms();
    this._lastPlace = null; this._lastMap = 0;
    if (this.el && this.floor != null) this._updateHud(true);
    this._hideFloorsForWalker(true);
    if (!quiet && changed) this._showUnitCard(e.unit);
  }

  _assignLights(e) {
    const pool = this._lightPool; if (!pool) return;
    const token = (this._lightTok = (this._lightTok || 0) + 1);
    const from = pool.map(l => l.intensity);
    const k = this._lampK();
    const apply = () => pool.forEach((l, i) => {
      const s = e.lights[i];
      if (s) { l.position.copy(s.pos); l.color.copy(s.color); l.distance = s.distance; l.decay = s.decay; l.userData.base = s.off ? 0 : s.intensity; } else l.userData.base = 0;
      l.userData.to = l.userData.base * k;
      l.intensity = 0;
    });
    if (from.every(v => v === 0)) { apply(); pool.forEach(l => { l.intensity = l.userData.to; }); return; }
    // quick cross-fade: out, move, in
    tween(160, k => { if (token === this._lightTok) pool.forEach((l, i) => { l.intensity = from[i] * (1 - k); }); })
      .then(() => { if (token !== this._lightTok) return; apply(); return tween(420, k => { if (token === this._lightTok) pool.forEach(l => { l.intensity = l.userData.to * k; }); }); });
  }

  // V19: a light switch in a flat → the real lights of that room (the walkthrough's light pool) fade out / back in
  _onAptLight({ unitId, room, on }) {
    const e = unitId && this.loaded && this.loaded.get(unitId); if (!e || !room) return;
    const pool = this._lightPool, k = this._lampK();
    e.lights.forEach((s, i) => {
      if (s.room !== room) return;
      s.off = !on;
      if (!pool || this.apt !== e.apt || !pool[i]) return;
      const l = pool[i], from = l.intensity, to = (on ? s.intensity : 0) * k; l.userData.base = on ? s.intensity : 0; l.userData.to = to;
      tween(on ? 260 : 160, q => { l.intensity = from + (to - from) * q; });
    });
  }

  _disposeEntry(e) {
    if (!e) return;
    this._unregister(e.src);
    if (e.monitor) { e.monitor.dispose(); e.monitor = null; }
    this.scene.remove(e.apt.group);
    try { e.apt.dispose ? e.apt.dispose() : disposeTree(e.apt.group); } catch (err) { console.warn(err); }
    this.loaded.delete(e.unit.id);
    if (this.apt === e.apt) { this.apt = null; this.aptGroup = null; }
  }

  // Keep at most MAX_APTS apartments: drop the farthest (never the current one or `keep`).
  _evict(keep) {
    while (this.loaded.size > MAX_APTS) {
      let worst = null, wd = -1;
      const P = this.player.pos;
      for (const e of this.loaded.values()) {
        if (e === keep || e.apt === this.apt) continue;
        const [x, z] = unitToWorld(e.unit, e.unit.width / 2, e.unit.depth / 2);
        const d = Math.hypot(P.x - x, (P.y - floorY(e.unit.building, e.unit.floor)) * 2, P.z - z);
        if (d > wd) { wd = d; worst = e; }
      }
      if (!worst) break;
      this._disposeEntry(worst);
    }
    if (this.commons) this._hideDuplicateDoor();
  }

  // Which loaded apartment contains the walker (same floor, inside its footprint incl. balcony)?
  _aptAt(pos) {
    for (const e of this.loaded.values()) {
      const u = e.unit;
      if (u.building !== this.bId) continue;
      const dy = pos.y - floorY(u.building, u.floor);
      if (dy < -0.6 || dy > 1.6) continue;
      const [lx, lz] = worldToLocal(u.building, pos.x, pos.z);
      const [uu, vv] = localToUnit(u, lx, lz);
      if (e.apt.real) { if (this._aptSpace(e, uu, vv)) return e; continue; }
      const B = this._aptBox(e);
      if (uu > B.u0 + 0.02 && uu < B.u1 - 0.02 && vv > 0.12 && vv < B.v1 + 0.3) return e;
    }
    return null;
  }

  // The extent of a loaded apartment in its own frame {u0, u1, v0, v1}. A flat built from its real interior gives its
  // true extent (apt.bbox: rooms and outdoor spaces, which may lie outside 0…width / 0…depth — negative u is normal).
  // The fitted-box builder: the box, widened by its outdoor room when it has one.
  _aptBox(e) {
    if (!e.box) {
      const bb = e.apt.bbox;
      if (bb && isFinite(bb.u0) && isFinite(bb.u1) && isFinite(bb.v0) && isFinite(bb.v1)) {
        const B = { u0: bb.u0, u1: bb.u1, v0: bb.v0, v1: bb.v1, real: true };
        for (const r of e.apt.rooms || []) for (const q of r.poly || []) { B.u0 = Math.min(B.u0, q[0]); B.u1 = Math.max(B.u1, q[0]); B.v0 = Math.min(B.v0, q[1]); B.v1 = Math.max(B.v1, q[1]); }
        for (const k of e.apt.decks || []) for (const q of k.poly || []) { B.u0 = Math.min(B.u0, q[0]); B.u1 = Math.max(B.u1, q[0]); B.v0 = Math.min(B.v0, q[1]); B.v1 = Math.max(B.v1, q[1]); }
        return (e.box = B);
      }
      const u = e.unit, m = GEOM.balconyDepth * 2, B = { u0: 0, u1: u.width, v0: 0, v1: u.depth };
      const grow = (a, b, pad = 0) => { if (!isFinite(a) || !isFinite(b)) return; B.u0 = Math.min(B.u0, a - pad); B.u1 = Math.max(B.u1, a + pad); B.v1 = Math.max(B.v1, b + pad); };
      for (const r of e.apt.rooms || []) if (OUTDOOR.has(r.kind)) { if (r.poly && r.poly.length) for (const p of r.poly) grow(p[0], p[1]); else grow(u.width / 2, u.depth + GEOM.balconyDepth); }
      const bp = e.apt.balconyPoint; if (bp) grow(bp.u, bp.v, GEOM.balconyDepth * 0.5);
      B.u0 = Math.max(B.u0, -m); B.u1 = Math.min(B.u1, u.width + m); B.v1 = Math.min(B.v1, u.depth + m);
      e.box = B;
    }
    return e.box;
  }

  // Real-interior flats: the room (or outdoor space) of a point in unit coordinates — its polygon; in a door opening
  // (the strip through the wall) the room on that side of the wall's centre line; on a deck bay its outdoor space;
  // within 0.3 m of a polygon (inside a wall line, on a threshold) the nearest one. null = not in this flat (the
  // corridor in front of the entrance included: the entrance opening counts from the middle of its wall).
  _aptSpace(e, u, v) {
    const rooms = e.rooms || (e.rooms = this._normalizeRooms(e.apt.rooms || [], e.unit));
    const B = this._aptBox(e);
    if (u < B.u0 - 0.4 || u > B.u1 + 0.4 || v < B.v0 - 0.4 || v > B.v1 + 0.4) return null;
    for (const r of rooms) if (r.poly && pointInPoly([u, v], r.poly)) return r;
    const byId = id => rooms.find(r => r.id === id) || null;
    for (const d of e.apt.doors || []) {
      const g = doorG(d), rx = u - g.p[0], rz = v - g.p[1], sa = rx * g.dir[0] + rz * g.dir[1], sn = rx * g.n[0] + rz * g.n[1];
      if (Math.abs(sa) > g.hw || Math.abs(sn) > g.t / 2 + 0.03) continue;
      if (d.type === 'entrance') return sn > 0 ? byId(d.rooms[1]) : null;
      return byId(d.rooms[sn < 0 ? 0 : 1]) || byId(d.rooms[sn < 0 ? 1 : 0]);
    }
    for (const k of e.apt.decks || []) if (k.poly && k.poly.length >= 3 && pointInPoly([u, v], k.poly)) return byId(k.space) || rooms.find(r => OUTDOOR.has(r.kind)) || null;
    let best = null, bd = 0.3;
    for (const r of rooms) { if (!r.poly) continue; const dd = distToPoly(u, v, r.poly); if (dd < bd) { bd = dd; best = r; } }
    if (best && v < 0.3) {   // by the entrance wall: the hall side of it is the corridor
      const [lx, lz] = unitToLocal(e.unit, u, v);
      if (corridorsOf(e.unit.building, e.unit.floor).some(c => lx > c.x0 && lx < c.x1 && lz > c.z0 && lz < c.z1)) return null;
    }
    return best;
  }

  _normalizeRooms(rooms, unit = this.unit) {
    const counts = {}, seen = {};
    // real interiors carry the plan's own room name (r.key = 'walk.room.kitchenLiving' …); same names are numbered
    const nameOf = r => (r.key && this.t(r.key, '') ) || this.t('walk.room.' + r.kind, EN['walk.room.' + r.kind] || r.name || r.kind);
    rooms.forEach(r => { const k = nameOf(r); counts[k] = (counts[k] || 0) + 1; });
    return rooms.map(r => {
      const poly = r.poly && r.poly.length >= 3 ? r.poly : null;
      const center = r.center || (poly ? polyCentroid(poly) : [unit.width / 2, unit.depth / 2]);
      const level = r.level || 0;
      const y = typeof r.y === 'number' ? r.y : 0;
      let label = nameOf(r);
      seen[label] = (seen[label] || 0) + 1;
      if (counts[label] > 1) label += ' ' + seen[label];
      return { ...r, poly, center, level, y, label };
    });
  }

  // Texture polish for a freshly built subtree: anisotropic filtering + mipmaps on every image map (shared textures once).
  _polish(root) {
    const A = this._aniso || 1; if (A <= 1 || !root) return;
    const KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'emissiveMap', 'clearcoatNormalMap'];
    root.traverse(o => {
      if (!o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) for (const k of KEYS) {
        const t = m[k];
        if (!t || !t.isTexture || t.isDataTexture && !t.generateMipmaps || t.anisotropy >= A || t.userData._aniso) continue;
        t.userData._aniso = true; t.anisotropy = A;
        if (t.version > 0 && this.renderer.properties.get(t).__webglTexture) t.needsUpdate = true;   // already on the GPU → re-apply
      }
    });
  }

  // Minimal closed, walkable volume. Used when apartment.js is missing or threw, and for every unit with walk:false
  // (no 3 × 4.5 m box fits the real flat; data.js then gives the clipped bounding box). Floor, ceiling, four plain
  // walls with a door opening at door.u on the entrance wall, one lamp. No outdoor room (balconyPoint: null).
  _fallbackApartment(unit) {
    const T = TYPES[unit.type] || {};
    const W = Math.max(1.3, unit.width || 3), D = Math.max(1.3, unit.depth || 4.5), t = 0.08, DW = 0.5, DH = 2.15;
    const H = Math.max(2.3, Math.min(LEVELS.ceiling, floorH(unit.building, unit.floor) - LEVELS.slab));
    const du = Math.max(DW + 0.05, Math.min(W - DW - 0.05, unit.door && isFinite(unit.door.u) ? unit.door.u : W / 2));
    const g = new THREE.Group(); g.name = 'walk-fallback-apt';
    const mFloor = new THREE.MeshStandardMaterial({ color: 0x8a7458, roughness: 0.6 });
    const mWall = new THREE.MeshStandardMaterial({ color: 0xe6dfd0, roughness: 0.92 });
    const box = (w, h, d, x, y, z, m, flag) => { if (w < 0.02 || d < 0.02) return; const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); if (flag) o.userData[flag] = true; g.add(o); };
    box(W, 0.1, D, W / 2, -0.05, D / 2, mFloor, 'floor');
    box(W, 0.06, D, W / 2, H + 0.03, D / 2, mWall, null);
    box(W, H, t, W / 2, H / 2, D - t / 2, mWall, 'solid');                                   // far wall
    box(t, H, D, t / 2, H / 2, D / 2, mWall, 'solid'); box(t, H, D, W - t / 2, H / 2, D / 2, mWall, 'solid');   // party walls
    box(du - DW, H, t, (du - DW) / 2, H / 2, t / 2, mWall, 'solid');                         // entrance wall, both sides of the door
    box(W - du - DW, H, t, (W + du + DW) / 2, H / 2, t / 2, mWall, 'solid');
    box(DW * 2, H - DH, t, du, (H + DH) / 2, t / 2, mWall, null);                             // lintel
    const l = new THREE.PointLight(0xffe2b8, 14, 9, 1.6); l.position.set(W / 2, H - 0.45, D / 2);
    const rooms = [{ kind: 'living', name: 'living', area: T.util || T.total || +(W * D).toFixed(1), center: [W / 2, D / 2], poly: [[0, 0], [W, 0], [W, D], [0, D]] }];
    return { group: g, rooms, entrance: { u: du, v: 0 }, balconyPoint: null, doorLeaf: null, balconyDoors: [], lights: [l], _fallback: true, dispose() { disposeTree(g); } };
  }

  _disposeApartment() {
    for (const e of [...this.loaded.values()]) this._disposeEntry(e);
    this.apt = null; this.aptGroup = null;
    if (this.commons) this._hideDuplicateDoor();
  }

  async _buildCommons(bId, floor) {
    const M = this.mods;
    let c = null;
    if (M.commons && M.commons.buildFloorCommons) {
      try { c = await M.commons.buildFloorCommons(bId, floor, this._finish()); } catch (e) { console.warn('[walk] buildFloorCommons threw', e); }
    }
    if (!c || !c.group) {
      c = this._fallbackCommons(bId, floor);
      if (floor === -1 && (this._parkFail = (this._parkFail || 0) + 1) === 2 && this.el) this._renderTeleports();   // the Parking chip goes
    }
    c.bId = bId; c.floor = floor;
    this._polish(c.group);
    const wrap = this.bWrap[bId];
    wrap.add(c.group);
    c.lifts = Array.isArray(c.lifts) ? c.lifts : [];
    for (const L of c.lifts) if (L && L.group && !L.group.parent) wrap.add(L.group);
    // Helper walkable pads inside each lift car (in case the car floor isn't flagged userData.floor).
    c._helpers = new THREE.Group(); c._helpers.name = 'walk-lift-pads'; wrap.add(c._helpers);
    c._infos = c.lifts.map((L, i) => { try { return this._liftInfo(L, i, bId, floor); } catch (e) { console.warn('[walk] lift ignored', e); return null; } }).filter(Boolean);
    const padGeo = new THREE.BoxGeometry(1.7, 0.02, CAR_DEPTH * 2 + 0.2);
    const padMat = new THREE.MeshBasicMaterial({ visible: false });
    for (const inf of c._infos) {
      const pad = new THREE.Mesh(padGeo, padMat);
      const [pwx, pwz] = localToWorldXZ(inf.bId, inf.car[0] + inf.n[0] * 0.1, inf.car[1] + inf.n[1] * 0.1), [plx, plz] = worldToLocal(bId, pwx, pwz);
      const [dnx, dnz] = dirToWorld(inf.bId, inf.n[0], inf.n[1]);
      pad.position.set(plx, floorY(bId, floor) - 0.01, plz);
      pad.rotation.y = Math.atan2(dnx, dnz) - BUILDINGS[bId].rotY;
      pad.userData.floor = true; pad.userData._helper = true; c._helpers.add(pad);
    }
    c._padGeo = padGeo; c._padMat = padMat;
    wrap.updateMatrixWorld(true);
    return c;
  }

  // Plain hall when commons.js is missing or threw for this floor: the hall rects (or the whole car park at −1) as a
  // floor, plain walls on the hall boundary with openings at the flat doors and the ground entrance, no lifts.
  _fallbackCommons(bId, floor) {
    const g = new THREE.Group(); g.name = 'walk-fallback-commons';
    const m = new THREE.MeshStandardMaterial({ color: 0x6b645a, roughness: 0.7 }), wm = new THREE.MeshStandardMaterial({ color: 0xd8d1c2, roughness: 0.9 });
    const y = floorY(bId, floor), H = 2.6, park = floor === -1, core = coresOf(bId, park ? 1 : floor)[0] || null;
    // the car park is one slab under the whole site: its world bbox seen in this building's frame
    const rects = park ? [bboxOf([[PARKING.x0, PARKING.z0], [PARKING.x1, PARKING.z0], [PARKING.x1, PARKING.z1], [PARKING.x0, PARKING.z1]].map(([x, z]) => worldToLocal(bId, x, z)))] : corridorsOf(bId, floor);
    for (const r of rects) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(r.x1 - r.x0, 0.1, r.z1 - r.z0), m);
      f.position.set((r.x0 + r.x1) / 2, y - 0.05, (r.z0 + r.z1) / 2); f.userData.floor = true; g.add(f);
    }
    const edges = park ? [{ axis: 'x', c: rects[0].z0, a0: rects[0].x0, a1: rects[0].x1, side: 1 }, { axis: 'x', c: rects[0].z1, a0: rects[0].x0, a1: rects[0].x1, side: -1 },
      { axis: 'z', c: rects[0].x0, a0: rects[0].z0, a1: rects[0].z1, side: 1 }, { axis: 'z', c: rects[0].x1, a0: rects[0].z0, a1: rects[0].z1, side: -1 }] : hallEdgesOf(bId, floor);
    const units = park ? [] : unitsOn(bId, floor);
    for (const e of edges) {
      const gaps = [];
      for (const u of units) if (u.run && u.run.axis === e.axis && Math.abs(u.run.c - e.c) < 0.03 && u.run.side === e.side && u.doorA > e.a0 - 0.01 && u.doorA < e.a1 + 0.01) gaps.push([u.doorA - 0.5, u.doorA + 0.5]);
      if (!park && isGround(floor) && core && core.entrance) {
        const a = e.axis === 'x' ? core.entrance[0] : core.entrance[1], cc = e.axis === 'x' ? core.entrance[1] : core.entrance[0];
        if (Math.abs(cc - e.c) < 0.06 && a > e.a0 - 0.01 && a < e.a1 + 0.01) gaps.push([a - 1.0, a + 1.0]);
      }
      gaps.sort((p, q) => p[0] - q[0]);
      let cur = e.a0;
      const seg = (a0, a1) => {
        if (a1 - a0 < 0.03) return;
        const w = new THREE.Mesh(e.axis === 'x' ? new THREE.BoxGeometry(a1 - a0, H, 0.1) : new THREE.BoxGeometry(0.1, H, a1 - a0), wm);
        const mid = (a0 + a1) / 2, off = e.c - e.side * 0.05;
        w.position.set(e.axis === 'x' ? mid : off, y + H / 2, e.axis === 'x' ? off : mid); w.userData.solid = true; g.add(w);
      };
      for (const [g0, g1] of gaps) { seg(cur, Math.min(g0, e.a1)); cur = Math.max(cur, g1); }
      seg(cur, e.a1);
    }
    g.add(new THREE.HemisphereLight(0xfff0dd, 0x333333, 0.8));
    return { group: g, lifts: [], doors: [], spawn: this._hallSpawn(bId, floor), bId, floor, _fallback: true, dispose() { disposeTree(g); } };
  }
  // A standing point of a floor when the commons give none: the centre of the largest hall rect; in the car park,
  // 2.5 m in front of the tower's first lift door (the floor-1 core projected down).
  _hallSpawn(bId, floor) {
    const core = coresOf(bId, floor === -1 ? 1 : floor)[0];
    if (floor === -1 && core && core.liftDoors[0]) { const d = core.liftDoors[0], n = (core.liftNormals && core.liftNormals[0]) || [0, 1]; return { x: d[0] + n[0] * 2.5, z: d[1] + n[1] * 2.5, yaw: Math.atan2(n[0], n[1]) + Math.PI }; }
    let best = null;
    for (const r of corridorsOf(bId, floor)) if (!best || (r.x1 - r.x0) * (r.z1 - r.z0) > (best.x1 - best.x0) * (best.z1 - best.z0)) best = r;
    if (best) return { x: (best.x0 + best.x1) / 2, z: (best.z0 + best.z1) / 2, yaw: best.x1 - best.x0 > best.z1 - best.z0 ? Math.PI / 2 : 0 };
    const fp = bboxOf(footprintOf(bId, floor === -1 ? 1 : floor)); return { x: (fp.x0 + fp.x1) / 2, z: (fp.z0 + fp.z1) / 2, yaw: 0 };
  }

  // One record per lift of the loaded floor. One core per tower (index 0); each lift has its own door and normal.
  _liftInfo(lift, i, bId, floor) {
    if (lift && BUILDINGS[lift.bId]) bId = lift.bId;   // the car park also holds the other towers' lifts
    const core = coresOf(bId, floor === -1 ? 1 : floor)[0], nd = Math.max(1, core.liftDoors.length);
    const di = typeof lift.doorIndex === 'number' && core.liftDoors[lift.doorIndex] ? lift.doorIndex : i % nd;
    const door = core.liftDoors[di], n = (core.liftNormals && core.liftNormals[di]) || core.liftNormal;
    const cd = lift.carDepth > 0 ? lift.carDepth : CAR_DEPTH;
    return { lift, core: 0, doorIndex: di, stair: core.stair, bId, floor, door, n, carDepth: cd, car: [door[0] - n[0] * cd, door[1] - n[1] * cd] };
  }

  // Commons builds a closed corridor leaf at every unit door; for each LOADED apartment hide it (apartment.js supplies the operable one).
  _hideDuplicateDoor() {
    for (const o of this._hiddenDoors || []) { o.visible = true; o.userData.solid = o.userData._solid; o.userData.action = o.userData._action; }
    this._hiddenDoors = [];
    const c = this.commons; if (!c) return;
    const ids = new Set(this.loaded.keys());
    if (ids.size) c.group.traverse(o => {
      const ud = o.userData || {}, a = ud.action;
      if ((a && a.type === 'aptDoor' && ids.has(a.unitId)) || (ud.doorLeaf && ids.has(ud.unitId))) {
        ud._solid = ud.solid; ud._action = a; ud.solid = false; delete ud.action; o.visible = false; this._hiddenDoors.push(o);
      }
    });
    this._dressEntrances();
    this._unregister('commons'); this._registerCommons(c);
  }
  // V20 (v0.7.1): the operable entrance leaf of a loaded flat is the SAME door as the corridor leaf hidden for it — it takes
  // that leaf's own materials (body + brass trim; never the gold shimmer clone), so tapping / opening a door never changes
  // its colour, on either face, in any style or building finish. Re-run on every commons (re)build and flat (re)load.
  _dressEntrances() {
    for (const o of this._hiddenDoors || []) {
      const ud = o.userData || {};
      if (!o.isMesh || !ud.doorLeaf || !/^vrc-door-/.test(o.name || '')) continue;
      const e = this.loaded.get(ud.unitId), fl = e && e.apt && e.apt.doorLeaf;
      if (!fl || !fl.userData || typeof fl.userData.dress !== 'function') continue;
      const body = ud._baseMat || o.material, tr = o.children.find(ch => ch.isMesh && ch.material);
      try { fl.userData.dress(body, tr ? tr.material : null); } catch (err) { console.warn('[walk] entrance leaf', err); }
    }
  }
  _registerCommons(c) {
    this._register(c.group, 'commons', false, new Set(c.lifts.map(L => L.group)));
    for (const L of c.lifts) if (L.group) this._register(L.group, 'commons', true);
    this._register(c._helpers, 'commons');
  }

  _activateCommons(c) {
    this.commons = c;
    this.liftInfos = c._infos || [];
    this._hiddenDoors = [];
    this._hideDuplicateDoor();   // also registers the commons colliders/actions
    this._adoptParking(c);
    this._roomsAttach(c);        // V10-doors: rooms behind the common-area doors (built lazily by the commons)
  }

  _disposeCommons(c = this.commons) {
    if (!c) return;
    if (c === this.commons) { this._unregister('commons'); this.commons = null; this.liftInfos = []; }
    try { c.dispose && c.dispose(); } catch (e) { console.warn(e); }
    for (const L of c.lifts || []) { if (L.group && L.group.parent) L.group.parent.remove(L.group); try { L.dispose && L.dispose(); } catch { /* optional */ } }
    if (c.group.parent) c.group.parent.remove(c.group);
    if (c._helpers) { c._helpers.parent && c._helpers.parent.remove(c._helpers); c._padGeo.dispose(); c._padMat.dispose(); }
  }

  async _setFloor(bId, floor) {
    if (this.commons && this.commons.bId === bId && this.commons.floor === floor) return;
    const c = await this._buildCommons(bId, floor);
    if (this.disposed) return;
    this._disposeCommons();
    this._activateCommons(c);
    this.floor = floor; this.bId = bId;
    this._hideFloorsForWalker(true);
    this._renderLiftPanel();
  }

  // Which facade floor bands to hide so the exterior never covers the interior we are in.
  _hideFloorsForWalker(force) {
    if (!this.complex || !this.complex.setHiddenFloor || this.floor == null) return;
    // outdoors and in the car park every facade is shown; on floor ≥ 1 the band of that floor of that tower is hidden
    const out = this.floor < 1 || this._isOutside(this.player.pos);
    const key = out ? 'out' : this.bId + ':' + this.floor;
    if (!force && key === this._hiddenKey) return;
    this._hiddenKey = key;
    try { for (const id of B_IDS) this.complex.setHiddenFloor(id, !out && id === this.bId ? this.floor : null); } catch (e) { console.warn('[walk] setHiddenFloor', e); }
  }

  // ======================= collider registry =======================
  _register(root, src, dyn = false, skip = null) {
    root.updateMatrixWorld(true);
    const walk = (o, act, solid, floor, d) => {
      if (skip && skip.has(o) && o !== root) return;
      const ud = o.userData || {};
      const a = ud.action ? o : act;
      const s = solid || !!ud.solid, f = floor || !!ud.floor, dd = d || !!ud.dynamic;
      if (o.isMesh) {
        // Toggleable blockers (balcony / sliding doors: userData.solid flips false while open) stay registered whatever
        // their state at build time; _near() skips them while solid === false and re-reads their box every frame.
        const tog = ud.solid === false || typeof ud.toggle === 'function';
        if ((s || ud.solid === false) && !f) this.solids.push({ o, src, dyn: dd || !!a || tog, box: null });
        if (f) { this.floors.push({ o, src, dyn: dd, box: null }); if (!ud._helper) this.floorReq = true; }
        if (a) this.actions.push({ o, root: a, src });
      }
      for (const c of o.children) walk(c, a, s && !o.isMesh, f && !o.isMesh, dd);
    };
    walk(root, null, false, false, dyn);
  }
  _unregister(src) {
    this.solids = this.solids.filter(e => e.src !== src);
    this.floors = this.floors.filter(e => e.src !== src);
    this.actions = this.actions.filter(e => e.src !== src);
    this.floorReq = this.floors.some(e => !e.o.userData._helper);
  }
  _near(list, p, r) {
    const out = [];
    for (const e of list) {
      if (!e.o.parent || e.o.userData.solid === false) continue;
      if (e.dyn || !e.box) { e.box = e.box || new THREE.Box3(); e.box.setFromObject(e.o); }
      if (e.box.distanceToPoint(p) < r) out.push(e.o);
    }
    return out;
  }
  // Solids around a walker. The street-level building shell (cars.js outline walls, 0–4 m high, just inside the facade
  // line) is for people and cars outside: inside an apartment it would wall up the balcony doors and swallow taps on
  // them, on floor 2 its top 0.4 m would stand in the hall, and on a car-park ramp that runs through a tower it would
  // close the portal — so it is left out there (the interior's own walls, railings and ramp walls do the job).
  _solidsNear(p, r, feet = p) {
    const out = this._near(this.solids, p, r);
    return this.outdoor && this._noShell(feet) ? out.filter(o => o.name !== 'outdoor-solid') : out;
  }
  _noShell(p) { return p.y > 2.5 || this._rampDist(p.x, p.z) < 0.3 || !!this._aptAt(p); }
  // Raycast treating every material as double-sided (walls may be thin planes seen from behind).
  _cast(objects, origin, dir, far) {
    if (!objects.length) return [];
    const ray = this._ray; ray.set(origin, dir); ray.near = 0; ray.far = far;
    const touched = [];
    for (const o of objects) {
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) if (m && m.side !== THREE.DoubleSide) { touched.push(m, m.side); m.side = THREE.DoubleSide; }
    }
    let hits;
    try { hits = ray.intersectObjects(objects, false); } finally { for (let i = touched.length - 2; i >= 0; i -= 2) touched[i].side = touched[i + 1]; }
    return hits;
  }

  // ======================= movement & collisions =======================
  _floorAt(x, y, z, entries) {
    // V10-doors: a stair well of the commons goes below grade (floor 1 → car park): the outdoor ground is no floor there
    const rs = this.commons && this.commons.rooms;
    if (rs && rs.inStair && entries.some(o => o.name === 'outdoor-floor') && rs.inStair(new THREE.Vector3(x, y, z))) entries = entries.filter(o => o.name !== 'outdoor-floor');
    const o = this._v1.set(x, y + STEP_UP, z);
    const hits = this._cast(entries, o, this._v2.set(0, -1, 0), STEP_UP + STEP_DOWN);
    return hits.length ? hits[0].point.y : null;
  }

  _hitNormal(h, fallbackDir) {
    if (!h.face) return fallbackDir.clone().negate();
    const n = h.face.normal.clone();
    if (h.object.isInstancedMesh && h.instanceId != null) { const m = new THREE.Matrix4(); h.object.getMatrixAt(h.instanceId, m); n.transformDirection(m); }
    n.transformDirection(h.object.matrixWorld); n.y = 0;
    if (n.lengthSq() < 1e-6) return fallbackDir.clone().negate();
    n.normalize();
    if (n.dot(fallbackDir) > 0) n.negate();
    return n;
  }

  // Sweep the player horizontally by `delta` with slide; returns actual movement length.
  _move(delta) {
    const P = this.player.pos, len0 = Math.hypot(delta.x, delta.z);
    if (len0 < 1e-6) return 0;
    const solids = this._solidsNear(P, len0 + 1.2);
    const floors = this._near(this.floors, P, len0 + 1.5);
    let moved = 0, d = new THREE.Vector3(delta.x, 0, delta.z);
    for (let iter = 0; iter < 2 && d.lengthSq() > 1e-8; iter++) {
      const len = d.length(), dir = d.clone().divideScalar(len);
      let allow = len, n = null;
      for (const h of RAY_HEIGHTS) {
        const hits = this._cast(solids, this._v1.set(P.x, P.y + h, P.z), dir, len + RADIUS);
        const hit = hits.find(x => !x.object.userData.floor);
        if (hit && hit.distance - RADIUS < allow) { allow = Math.max(0, hit.distance - RADIUS - 0.005); n = this._hitNormal(hit, dir); }
      }
      if (allow > 1e-5) {
        const nx = P.x + dir.x * allow, nz = P.z + dir.z * allow;
        const fy = this._floorAt(nx, P.y, nz, floors);
        if (fy === null && this.floorReq) { n = n || dir.clone().negate(); allow = 0; }
        else { P.x = nx; P.z = nz; if (fy !== null) this._targetY = fy; moved += allow; }
      }
      if (!n || allow >= len - 1e-5) break;
      const rem = d.clone().multiplyScalar(1 - allow / len);
      d = rem.sub(n.clone().multiplyScalar(rem.dot(n)));   // slide along the wall
    }
    this._depenetrate(1, solids);
    return moved;
  }

  _depenetrate(iters = 1, solids = null) {
    const P = this.player.pos;
    solids = solids || this._solidsNear(P, 1.2);
    if (!solids.length) return;
    const dir = this._v2;
    for (let k = 0; k < iters; k++) {
      let px = 0, pz = 0;
      for (let i = 0; i < 8; i++) {
        const a = i / 8 * Math.PI * 2; dir.set(Math.cos(a), 0, Math.sin(a));
        for (const h of [0.3, 1.0]) {
          const hit = this._cast(solids, this._v1.set(P.x, P.y + h, P.z), dir, RADIUS).find(x => !x.object.userData.floor);
          if (hit) { const push = RADIUS - hit.distance; px -= dir.x * push / 2; pz -= dir.z * push / 2; }
        }
      }
      if (Math.abs(px) + Math.abs(pz) < 1e-4) break;
      const fy = this._floorAt(P.x + px, P.y, P.z + pz, this._near(this.floors, P, 1.5));
      if (fy === null && this.floorReq) break;
      P.x += px; P.z += pz;
    }
  }

  _isFree(x, y, z, margin = 0.08) {
    const p = new THREE.Vector3(x, y, z);
    const solids = this._solidsNear(p, 1.0), floors = this._near(this.floors, p, 1.5);
    if (this.floorReq && this._floorAt(x, y, z, floors) === null) return false;
    const down = this._cast(solids, new THREE.Vector3(x, y + 1.9, z), new THREE.Vector3(0, -1, 0), 1.85);
    if (down.some(h => !h.object.userData.floor)) return false;
    const dir = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      const a = i / 8 * Math.PI * 2; dir.set(Math.cos(a), 0, Math.sin(a));
      for (const h of [0.3, 1.0]) if (this._cast(solids, new THREE.Vector3(x, y + h, z), dir, RADIUS + margin).some(q => !q.object.userData.floor)) return false;
    }
    return true;
  }
  // Nearest free standing spot around (x,z) — spiral search.
  _freeSpot(x, y, z, maxR = 1.6, margin = 0.08, accept = null) {
    if (this._isFree(x, y, z, margin)) return [x, z];
    for (let r = 0.15; r <= maxR; r += 0.15) {
      const n = Math.max(8, Math.round(r * 16));
      for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r; if ((!accept || accept(px, pz)) && this._isFree(px, y, pz, margin)) return [px, pz]; }
    }
    return [x, z];
  }

  // ======================= placing the camera =======================
  _unitPoint(u, v, level = 0) {
    const [x, z] = unitToWorld(this.unit, u, v);
    return new THREE.Vector3(x, floorY(this.unit.building, this.unit.floor), z);
  }
  _unitDirYaw(du, dv) {
    const U = this.unit.frame.U, V = this.unit.frame.V;
    const [wx, wz] = dirToWorld(this.unit.building, U[0] * du + V[0] * dv, U[1] * du + V[1] * dv);
    return yawFromDir(wx, wz);
  }
  _place(pos, yaw, pitch = -0.04) {
    const P = this.player;
    P.pos.copy(pos); this._targetY = pos.y; P.vel.set(0, 0, 0);
    P.yaw = P.tYaw = yaw; P.pitch = P.tPitch = pitch;
    this.glide = null; this.touched360 = false;
    this._syncCamera();
    this._hideFloorsForWalker(true);
  }

  // Resolve a start/teleport target to {floor, pos, yaw}
  _spot(where) {
    const u = this.unit, apt = this.apt;
    const unitFloor = u.floor;
    // no outdoor room (or the fallback volume): 'balcony' degrades to 'apartment'
    if (where === 'balcony' && !(apt && apt.balconyPoint) && !(this.rooms || []).some(r => OUTDOOR.has(r.kind))) where = 'apartment';
    if (where === 'lobby' || where === 'parking') return { floor: where === 'lobby' ? 1 : -1, spawn: true };
    if (where === 'corridor' || (where && where.door)) return this._doorSpot((where && where.door) || u);
    if (where === 'entrance' || where === 'outside') return { floor: 1, bId: u.building, outdoor: where };   // resolved by _outdoorSpot once the lobby is loaded
    if (apt && apt.real && (where === 'balcony' || where === 'apartment' || !where || (typeof where === 'string' && !['lobby', 'parking', 'corridor', 'entrance', 'outside'].includes(where)))) {
      // real interior: the builder's own standing points (clear of furniture and door swings)
      const bp = apt.balconyPoint;
      const r = where === 'balcony' ? (this.rooms.find(x => bp && x.id === bp.id) || this.rooms.find(x => OUTDOOR.has(x.kind) && !x.detached) || this.rooms.find(x => OUTDOOR.has(x.kind)))
        : (this.rooms.find(x => x.kind === 'living') || this.rooms.find(x => x.kind === 'bedroom') || this.rooms.find(x => !OUTDOOR.has(x.kind)));
      // "Apartment": the builder's own living-room viewpoint (a standing place with the long view of the room in
      // sight, clear of furniture and door swings) when it lies in that room; else the room's standing point
      const V = where !== 'balcony' && r && apt.views && (apt.views.living || apt.views.bedroom);
      if (V && V.pos && V.target && r.poly && pointInPoly([V.pos[0], V.pos[2]], r.poly)) {
        const du = V.target[0] - V.pos[0], dv = V.target[2] - V.pos[2];
        if (Math.hypot(du, dv) > 0.5) return { floor: unitFloor, pos: this._unitPoint(V.pos[0], V.pos[2]), yaw: this._unitDirYaw(du, dv), pitch: -0.07, free: true, room: r };
      }
      if (r) return this._roomSpot(r);
    }
    if (where === 'balcony') {
      const out = this.rooms.find(r => OUTDOOR.has(r.kind));
      const bp = (apt && apt.balconyPoint) || { u: out.center[0], v: out.center[1] };
      // look out over the railing: along +v, or sideways when the outdoor room is on a lateral facade
      const du = bp.u < 0 ? -1 : bp.u > u.width ? 1 : 0;
      return { floor: unitFloor, pos: this._unitPoint(bp.u, bp.v), yaw: this._unitDirYaw(du, du ? 0 : 1), outRoom: out, free: true };
    }
    if (where && where.room) return this._roomSpot(where.room);
    // apartment: stand at the entrance side of the living room, looking into the flat
    const liv = this.rooms.find(r => r.kind === 'living') || this.rooms.find(r => !OUTDOOR.has(r.kind)) || null;
    if (liv) {
      const vs = liv.poly ? liv.poly.map(p => p[1]) : [liv.center[1] - 1.5];
      const v = Math.min(Math.min(...vs) + 0.9, liv.center[1]);
      // toward the windows: the far wall, or a side wall for the flats whose only facade is lateral
      const sf = u.frontFacade === false && u.sideFacades ? (u.sideFacades.right ? 1 : u.sideFacades.left ? -1 : 0) : 0;
      return { floor: unitFloor, pos: this._unitPoint(liv.center[0], v), yaw: this._unitDirYaw(sf || 0.18, sf ? 0.55 : 1), free: true };
    }
    const e = (apt && apt.entrance) || { u: u.door.u, v: 0 };
    return { floor: unitFloor, pos: this._unitPoint(e.u, 1.0), yaw: this._unitDirYaw(0, 1), free: true };
  }
  // In the hall, a little to the side of a flat's entrance door, looking at it diagonally. The halls of a point tower
  // are short and cranked, so the spot is searched: first choice 1.9 m beside the door, then closer, always inside a
  // hall rect of that floor. A leaf that opens into the hall (most do) swings towards its hinge: the spot is on the
  // latch side, so the open leaf never stands between the visitor and the opening.
  _doorSpot(d) {
    const halls = corridorsOf(d.building, d.floor);
    const inHall = (x, z, m = 0.32) => halls.some(r => x > r.x0 + m && x < r.x1 - m && z > r.z0 + m && z < r.z1 - m);
    let pref = d.door.u > 1.9 ? -1 : 1, outward = false;
    try {
      const le = this.loaded.get(d.id), rec = le && (le.apt.doors || []).find(q => q.type === 'entrance');
      if (rec && rec.hingeAt && rec.p) { pref = rec.hingeAt[0] - rec.p[0] > 0 ? -1 : 1; outward = rec.swing === 'HALL' || (rec.swingSign != null && rec.swingSign < 0); }
      else { const I = interiorOf(d), ed = I && I.doors.find(q => q.type === 'entrance'); if (ed && ed.dir && Math.abs(ed.dir[0]) > 0.5 && ed.hinge) { pref = ed.dir[0] > 0 ? 1 : -1; outward = ed.swing === 'HALL'; } }
    } catch { /* no interior data */ }
    let best = null;
    const tryAt = (du, back, m) => { const [x, z] = unitToLocal(d, d.door.u + du, -back); if (inHall(x, z, m)) { best = [x, z]; return true; } return false; };
    search: {
      for (const back of [0.85, 1.2, 0.6]) for (const side of [1.9, 1.3, 0.8]) if (tryAt(pref * side, back)) break search;
      // no room on the latch side: straight in front of the door, beyond the reach of the open leaf
      for (const back of [1.45, 1.2, 1.7, 1.0]) if (tryAt(pref * 0.25, back, 0.3) || tryAt(0, back, 0.3)) break search;
      for (const back of [0.85, 1.2, 0.6]) for (const side of [1.9, 1.3, 0.8]) if (tryAt(-pref * side, back)) break search;
      for (const back of [0.85, 0.6]) if (tryAt(0, back, 0.26)) break search;
    }
    if (!best) best = unitToLocal(d, d.door.u, -0.8);
    const [tx, tz] = unitToLocal(d, d.door.u, 0.35);
    const [wx, wz] = localToWorldXZ(d.building, best[0], best[1]), [dx, dz] = dirToWorld(d.building, tx - best[0], tz - best[1]);
    return { floor: d.floor, bId: d.building, pos: new THREE.Vector3(wx, floorY(d.building, d.floor), wz), yaw: yawFromDir(dx, dz), free: true };
  }
  // Outside the tower. 'entrance': on the forecourt in front of the lobby doors, facing the video intercom beside them
  // (the commons' own record when the lobby is loaded, else the contract position). 'outside': in the courtyard, a few
  // steps from the entrance toward the centre of the site, looking across the yard.
  _outdoorSpot(bId, kind) {
    const c = coresOf(bId, 1)[0];
    if (!c || !c.entrance || !c.entranceNormal) return null;
    const [ex, ez] = c.entrance, [nx, nz] = c.entranceNormal, y = floorY(bId, 1);
    if (kind === 'outside') {
      const [wx, wz] = localToWorldXZ(bId, ex + nx * 3, ez + nz * 3), dx = SITE_CENTER[0] - wx, dz = SITE_CENTER[1] - wz, L = Math.hypot(dx, dz) || 1, k = Math.min(7, L * 0.45);
      return { floor: 1, bId, pos: new THREE.Vector3(wx + dx / L * k, y, wz + dz / L * k), yaw: yawFromDir(dx, dz), pitch: 0.02, free: true };
    }
    let tx = -nz, tz = nx, ix, iz;
    const ic = this.commons && this.commons.bId === bId && (this.commons.intercoms || [])[0];
    if (ic && isFinite(ic.x) && isFinite(ic.z)) { ix = ic.x; iz = ic.z; if ((ix - ex) * tx + (iz - ez) * tz < 0) { tx = -tx; tz = -tz; } }
    else { ix = ex + nx * 0.1 + tx * INTERCOM_DX; iz = ez + nz * 0.1 + tz * INTERCOM_DX; }
    const [x, z] = localToWorldXZ(bId, ex + nx * 1.4 + tx * 0.95, ez + nz * 1.4 + tz * 0.95), [wx, wz] = localToWorldXZ(bId, ix, iz);
    return { floor: 1, bId, pos: new THREE.Vector3(x, y, z), yaw: yawFromDir(wx - x, wz - z), pitch: -0.14 };
  }
  _roomSpot(r) {
    const u = this.unit;
    if (this.apt && this.apt.real && r.center) {
      let [pu, pv] = r.stand || r.center, look = null, pitch;
      if (!OUTDOOR.has(r.kind) && r.kind !== 'living' && r.poly) {
        // kitchen niche, hall, bathroom, a first bedroom: the builder's own viewpoint of that room when it has one
        // (apt.views.<kind>: a standing place with its subject in sight); a room without daylight and without a
        // viewpoint is looked at along its longest diagonal, not into the nearest corner
        const V = this.apt.views && this.apt.views[r.kind];
        if (V && V.pos && V.target && pointInPoly([V.pos[0], V.pos[2]], r.poly) && Math.hypot(V.target[0] - V.pos[0], V.target[2] - V.pos[2]) > 0.5) {
          pu = V.pos[0]; pv = V.pos[2]; look = [V.target[0] - pu, V.target[2] - pv]; pitch = -0.1;
        } else {
          let I = null; try { I = interiorOf(u); } catch { I = null; }
          if (!(I && (I.windows || []).some(w => w.room === r.id && !w.partition))) {
            let bd = -1; for (const q of r.poly) { const d = Math.hypot(q[0] - pu, q[1] - pv); if (d > bd) { bd = d; look = [q[0] - pu, q[1] - pv]; } }
            pitch = -0.1;
          }
        }
      }
      look = look || this._roomLook(r, [pu, pv]);
      return { floor: u.floor, pos: this._unitPoint(pu, pv), yaw: this._unitDirYaw(look[0], look[1]), pitch, free: true, room: r };
    }
    if (OUTDOOR.has(r.kind)) {
      const bp = this.apt && this.apt.balconyPoint;
      const useBp = bp && r.level === (bp.level || 0) && (!r.poly || pointInPoly([bp.u, bp.v], r.poly));
      const [pu, pv] = useBp ? [bp.u, bp.v] : r.center;
      return { floor: u.floor, pos: this._unitPoint(pu, pv), yaw: this._unitDirYaw(0, 1), free: true, room: r };
    }
    // Stand back from the room centre (toward the corridor) and look toward the facade.
    const vs = r.poly ? r.poly.map(p => p[1]) : [r.center[1]];
    const v = Math.max(Math.min(...vs) + 0.8, Math.min(r.center[1], Math.min(...vs) + 1.4));
    return { floor: u.floor, pos: this._unitPoint(r.center[0], this.mode === '360' ? r.center[1] : v), yaw: this._unitDirYaw(0, 1), free: true, room: r };
  }
  // Where to look when put into a room of a real-interior flat (unit-local direction): an outdoor space — out over
  // the railing (the normal of its door); a room — towards the middle of its largest window, else of its balcony
  // door; a room without daylight (hall, bathroom) — into the room as one enters it through its door.
  _roomLook(r, at = r.stand || r.center, unit = this.unit, doors = (this.apt && this.apt.doors) || null) {
    const nrm = (x, z) => { const L = Math.hypot(x, z); return L > 1e-3 ? [x / L, z / L] : null; };
    let I = null; try { I = interiorOf(unit); } catch { I = null; }
    doors = doors || (I && I.doors) || [];
    if (OUTDOOR.has(r.kind) || r.outdoor) {
      const d = doors.find(q => (q.type === 'balcony' || !q.type) && Array.isArray(q.rooms) && q.rooms[1] === r.id);
      if (d) { const g = doorG(d); return [g.n[0], g.n[1]]; }
      const c = I && I.rooms && I.rooms.length ? polyCentroid(I.rooms.map(q => q.c || polyCentroid(q.poly))) : [unit.width / 2, unit.depth / 2];
      return nrm(at[0] - c[0], at[1] - c[1]) || [0, 1];
    }
    let best = null, bl = 0;
    for (const w of (I && I.windows) || []) {
      if (w.room !== r.id || !w.pts || w.pts.length < 2 || w.partition) continue;
      let L = 0; for (let i = 1; i < w.pts.length; i++) L += Math.hypot(w.pts[i][0] - w.pts[i - 1][0], w.pts[i][1] - w.pts[i - 1][1]);
      if (L > bl) { bl = L; const a = w.pts[0], b = w.pts[w.pts.length - 1], m = w.pts[Math.floor(w.pts.length / 2)]; best = w.pts.length > 2 ? m : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
    }
    if (best) { const v = nrm(best[0] - at[0], best[1] - at[1]); if (v) return v; }
    const bd = doors.find(q => q.type === 'balcony' && Array.isArray(q.rooms) && q.rooms[0] === r.id);
    if (bd) { const g = doorG(bd), v = nrm(g.p[0] - at[0], g.p[1] - at[1]); if (v) return v; }
    const ed = doors.find(q => q.type !== 'balcony' && Array.isArray(q.rooms) && q.rooms.includes(r.id) && (q.type === 'entrance' || q.type === 'interior'))
      || doors.find(q => q.type === 'passage' && Array.isArray(q.rooms) && q.rooms.includes(r.id));
    if (ed) { const g = doorG(ed), v = nrm(at[0] - g.p[0], at[1] - g.p[1]); if (v) return v; }
    return [0, 1];
  }

  // v0.16.1: the flat that a GT start left for later (see enter) — built before the visitor walks anywhere
  async _ensureInterior() {
    if (!this._aptLater || this.disposed) return this._interiorP || null;
    this._aptLater = false;
    return (this._interiorP = (async () => {
      try {
        await this._texReady(); if (this.disposed) return;
        await this._buildApartment(); if (this.disposed) return;
        if (!this.commons) await this._setFloor(this.unit.building, this.floor != null ? this.floor : 1);
        this._renderRooms(); this._updateHud(true);
      } catch (e) { console.warn('[walk] interior', e); }
    })());
  }
  async _goto(where, { instant = false, skipFloor = false } = {}) {
    if (this.riding || !this.unit) return;
    if (this._aptLater && !this._gtBoot) await this._ensureInterior();
    if (!instant) await this._fade(true);
    try {
      let s = this._spot(where);
      const bId = s.bId || this.unit.building;
      if (skipFloor && !s.spawn) { this.floor = s.floor; this.bId = bId; }   // commons follow in _streamWorld
      else await this._setFloor(bId, s.floor);
      if (this.disposed) return;
      if (s.outdoor) { this._initOutdoor(); s = this._outdoorSpot(bId, s.outdoor) || { floor: 1, spawn: true }; }   // no entrance data → the lobby
      if (s.spawn) {
        const cs = this.commons && this.commons.spawn, sp = cs && isFinite(cs.x) && isFinite(cs.z) ? cs : this._hallSpawn(bId, s.floor);
        const [x, z] = localToWorldXZ(bId, sp.x, sp.z);
        s = { floor: s.floor, pos: new THREE.Vector3(x, floorY(bId, s.floor), z), yaw: (sp.yaw || 0) + BUILDINGS[bId].rotY, free: true };
      }
      const pos = s.pos.clone();
      if (s.free) {
        const fy = this._floorAt(pos.x, pos.y + 0.3, pos.z, this._near(this.floors, pos, 2));
        if (fy !== null) pos.y = fy;
        // a room of a real interior: the builder's standing point (0.27 m clear) — if it is tight, a free place of
        // the SAME room, never the neighbouring one
        const cur = s.room && this.unit && this.loaded.get(this.unit.id), real = !!(cur && cur.apt.real);
        const same = real ? (x, z) => { const [lx, lz] = worldToLocal(this.unit.building, x, z), [uu, vv] = localToUnit(this.unit, lx, lz); return this._aptSpace(cur, uu, vv) === s.room; } : null;
        const [fx, fz] = this._freeSpot(pos.x, pos.y, pos.z, 1.6, real ? 0.02 : 0.08, same); pos.x = fx; pos.z = fz;
      }
      this._place(pos, s.yaw, s.pitch);
      if (where === 'apartment' && this.loaded.get(this.unit.id)?.fallback && this.el) this._toast(this.t('walk.noModel'), 3200);
      if (where === 'balcony' || (where && where.room && OUTDOOR.has(where.room.kind)) || (s.room && OUTDOOR.has(s.room.kind))) this._openBalconyDoorAt(pos, s.room || (where && where.room) || null);
      this.player.eye = this.mode === '360' ? EYE_360 : EYE;
      this._lastPlace = null;
      this._updateHud(true);
    } finally { if (!instant) await this._fade(false); }
  }

  // ======================= modes =======================
  setMode(m) {
    this.mode = m === '360' ? '360' : 'walk';
    this._applyMode();
    if (this.mode === '360') {
      // snap to the centre of the room we're in (or stay put outside the apartment)
      const r = this._currentRoom();
      if (r) {
        const s = this._roomSpot(r);
        const [fx, fz] = this._freeSpot(s.pos.x, s.pos.y, s.pos.z, 1.0);
        s.pos.x = fx; s.pos.z = fz;
        this._place(s.pos, this.player.yaw, this.player.pitch);
      }
      this.player.eye = EYE_360; this.touched360 = false;
    } else this.player.eye = EYE;
  }
  _applyMode() {
    this.root.classList.toggle('m360', this.mode === '360');
    this.el.modeSeg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === this.mode));
  }

  // ======================= "3D live" ↔ "360° real" (js/pano-tour.js) =======================
  // The 360° tour (pre-rendered panoramas per layout × design × light mode, plus lobbies and lift halls) is shown by
  // js/pano-tour.js in a layer INSIDE the walkthrough: the pill at the top centre stays where it is in both modes, so
  // one press goes to the panorama point nearest to where the visitor stands, looking the same way, in the same
  // design and light; the other press comes back to that point's position in the live 3D with the view kept.
  //   · same layout: unit-local position of the point, yaw in the flat's frame (camera rotation.y; 0 looks to −v);
  //   · a layout shown through a representative layout's panoramas ("sample apartment" badge in the viewer): the same
  //     kind of room, the view direction kept RELATIVE TO THE WINDOW WALL of that room (_roomLook);
  //   · lobby / lift hall: building-local x, z and yaw; a lift hall rendered on another floor of the same plate is
  //     exact, one of another plate is a sample (first point, compass direction kept).
  // The pill is visible whenever panoramas exist for the place the visitor is in; nowhere else (lift car, car park,
  // courtyard, another tower's lobby).
  _tourOn() { return this.opts.pano !== false && !!(PROJECT.features && PROJECT.features.photoTour) && !this._panoFailed; }
  _tourLoad() {
    if (this._tourP) return this._tourP;
    if (!this._tourOn()) return (this._tourP = Promise.resolve(null));
    return (this._tourP = (async () => {
      try {
        const inj = this.mods && this.mods.panoTour;
        const mod = inj && typeof (inj.openPanoTour || inj.default) === 'function' ? inj : await import('../pano-tour.js');
        const man = await mod.tourReady;
        this._tour = { mod, man: man && man.types ? man : { types: {} } };
      } catch (e) { console.info('[walk] 360° tour unavailable', e && e.message); this._panoFailed = true; this._tour = null; }
      this._modesKey = null; if (!this.disposed) this._renderModes();
      return this._tour;
    })());
  }
  // points of a manifest entry (a style of a layout, or a common area) in a light mode, else in any mode it has
  _tourPts(e, mode = this.envMode) {
    if (!e) return [];
    const M = e.modes || {};
    return (M[mode] && M[mode].points) || (Object.values(M).find(x => x && x.points && x.points.length) || {}).points || e.points || [];
  }
  // What the 360° tour has for the place the visitor stands in, or null.
  _tourAt() {
    const T = this._tour; if (!T || !this.unit || this.riding || this.drive || this.floor == null || this.busy) return null;
    const P = this.player.pos;
    if (this._carOf(P)) return null;
    const room = this._currentRoom();
    if (room) {
      const r = typeof T.mod.tourTypeFor === 'function' ? T.mod.tourTypeFor(this.unit.type) : null;
      return r && T.man.types[r.type] ? { scene: 'apt', type: r.type, foreign: r.type !== this.unit.type, room } : null;
    }
    if (this.floor < 1 || this.bId !== this.unit.building || this._isOutside(P) || this._aptAt(P)) return null;
    const C = typeof T.mod.tourCommons === 'function' ? T.mod.tourCommons(this.bId) : null, key = isGround(this.floor) ? 'lobby' : 'corridor', entry = C && C[key];
    if (!entry || !this._tourPts(entry).length) return null;
    const pl = plateOf(this.bId, this.floor);
    return { scene: key, entry, exact: key === 'lobby' ? entry.floor === this.floor : !!pl && pl === plateOf(this.bId, entry.floor) };
  }
  // rooms + outdoor spaces of a layout from the data (unit coordinates), and the one a point lies in
  _typeRooms(type) {
    let I = null; try { I = interiorOf(type); } catch { I = null; }
    return I ? [...I.rooms.map(r => ({ id: r.id, kind: r.kind, poly: r.poly, c: r.c })), ...(I.outdoor || []).map(r => ({ id: r.id, kind: r.kind, poly: r.poly, c: r.c, outdoor: true }))] : [];
  }
  _typeRoomAt(type, u, v) {
    const R = this._typeRooms(type);
    let best = R.find(r => r.poly && pointInPoly([u, v], r.poly)) || null, bd = Infinity;
    if (!best) for (const r of R) { const d = r.poly ? distToPoly(u, v, r.poly) : Infinity; if (d < bd) { bd = d; best = r; } }
    return best;
  }
  // camera yaw, in the flat's own frame, of a room's "look" direction (towards its window wall — see _roomLook)
  _lookYaw(type, room, at) {
    let doors = null; try { const I = interiorOf(type); doors = I && I.doors; } catch { doors = null; }
    const d = this._roomLook(room, at, type, doors || []);
    return Math.atan2(-d[0], -d[1]);
  }
  _soonTip() {
    const s = this.el.soon; s.classList.add('show');
    clearTimeout(this._soonT); this._soonT = setTimeout(() => s.classList.remove('show'), 2200);
  }
  _renderModes() {
    if (!this.el || !this.el.modes) return;
    const real = !!this._pano, show = real || !!this._tourAt();
    const key = `${show}|${real}`;
    if (key === this._modesKey) return;
    this._modesKey = key;
    this.el.modes.hidden = !show;
    this.root.classList.toggle('nomodes', !show);
    const [b3, bR] = this.el.modes.children;
    b3.classList.toggle('on', !real); bR.classList.toggle('on', real);
    b3.setAttribute('aria-pressed', String(!real)); bR.setAttribute('aria-pressed', String(real));
    bR.classList.remove('off'); bR.setAttribute('aria-disabled', 'false'); bR.title = '';
  }
  _resumeLive() { if (!this._photoPaused) return; this._photoPaused = false; this.clock.getDelta(); }

  /** Jump into the live 3D at a room of the current apartment: kind ('living', 'bedroom', 'balcony'…, or 'corridor',
   *  'lobby', 'parking', 'apartment'), index = 0-based among rooms of that kind. */
  async jumpToRoom(kind, index = 0) {
    if (kind && typeof kind === 'object') ({ kind, index = 0 } = kind);
    this._resumeLive();
    await this._ready;
    if (this.disposed || !this.unit) return false;
    // just placed from a 360° state (enter): that placement — same room kind, view direction kept — stands
    if (this._tourArrived && performance.now() - this._tourArrived < 5000) { this._tourArrived = 0; return true; }
    if (this._pano) await this._closePano(null);
    if (this.riding) return false;
    kind = String(kind || 'living').toLowerCase();
    if (['lobby', 'corridor', 'parking', 'apartment'].includes(kind)) { await this._goto(kind); return true; }
    if (kind === 'lift') { await this._goto('corridor'); return true; }
    const same = (this.rooms || []).filter(r => r.kind === kind);
    const r = same[Math.max(0, Math.min(same.length - 1, index | 0))]
      || (OUTDOOR.has(kind) ? (this.rooms || []).find(x => OUTDOOR.has(x.kind)) : null)
      || (this.rooms || []).find(x => x.kind === 'living');
    if (!r) { await this._goto('apartment'); return true; }
    await this._goto({ room: r });
    return true;
  }

  // Live 3D → 360°: the panorama point nearest to where the visitor stands, same view direction, design and light.
  async _openPano() {
    if (this._pano || this._panoBusy || !this.unit || this.riding || this.busy) return;
    this._panoBusy = true;
    let T = null, place = null;
    try { T = await this._tourLoad(); place = T && this._tourAt(); } catch (e) { console.warn(e); }
    if (!T || !place || this.disposed) { this._panoBusy = false; this._renderModes(); if (!this.disposed) this._soonTip(); return; }
    const open = T.mod.openPanoTour || T.mod.default;
    const P = this.player, unit = this.unit;
    const back = { pos: P.pos.clone(), yaw: P.yaw, pitch: P.pitch, floor: this.floor, bId: this.bId, room: place.room || null };
    const o = { unitId: unit.id, styleId: this.styleId, mode: this.envMode, timeMode: this.envMode, pitch: P.pitch, embedded: true, exit: true, i18n: this.i18n, lang: this.lang, dir: this.dir };
    const entry = { scene: place.scene, foreign: !!place.foreign, exact: place.scene === 'apt' ? !place.foreign : !!place.exact, dist: null, yawLive: P.yaw };
    if (place.scene === 'apt') {
      const TT = T.man.types[place.type], st = (TT.styles && (TT.styles[this.styleId] || Object.values(TT.styles).find(x => this._tourPts(x).length))) || null, pts = this._tourPts(st);
      const uv = this._unitUV(P.pos) || { u: 0, v: 0 }, yawA = wrapPi(P.yaw - unitYaw(unit) - BUILDINGS[unit.building].rotY);
      let pt = null, yaw = yawA;
      if (!place.foreign) {
        // the nearest point of the room the visitor stands in; a room without a point of its own → the nearest of all
        const rid = place.room && place.room.id, own = rid ? pts.filter(q => (this._typeRoomAt(place.type, q.pos[0], q.pos[1]) || {}).id === rid) : [];
        let bd = Infinity;
        for (const q of own.length ? own : pts) { const d = Math.hypot(q.pos[0] - uv.u, q.pos[1] - uv.v); if (d < bd) { bd = d; pt = q; } }
        entry.dist = pt ? +bd.toFixed(3) : null; entry.sameRoom = own.length > 0;
      } else {
        // sample layout: the same kind of room (same index among rooms of that kind where it exists)
        const live = place.room, kind = live.kind, idx = Math.max(0, (this.rooms || []).filter(r => r.kind === kind).indexOf(live));
        const RR = this._typeRooms(place.type), same = RR.filter(r => r.kind === kind);
        const tr = same[Math.min(idx, same.length - 1)] || (OUTDOOR.has(kind) ? RR.find(r => r.outdoor) : null) || RR.find(r => r.kind === 'living') || RR[0] || null;
        const inRoom = tr ? pts.filter(q => (this._typeRoomAt(place.type, q.pos[0], q.pos[1]) || {}).id === tr.id) : [];
        const pool = inRoom.length ? inRoom : pts.filter(q => q.room === kind).length ? pts.filter(q => q.room === kind) : pts.filter(q => q.room === 'living').length ? pts.filter(q => q.room === 'living') : pts;
        const c = (tr && tr.c) || [0, 0]; let bd = Infinity;
        for (const q of pool) { const d = Math.hypot(q.pos[0] - c[0], q.pos[1] - c[1]); if (d < bd) { bd = d; pt = q; } }
        if (pt) {
          const pr = this._typeRoomAt(place.type, pt.pos[0], pt.pos[1]) || tr;
          const rel = wrapPi(yawA - this._lookYaw(unit.type, live, [uv.u, uv.v]));
          yaw = wrapPi(this._lookYaw(place.type, pr, [pt.pos[0], pt.pos[1]]) + rel);
          entry.rel = rel; entry.room = kind; entry.repRoom = pr ? pr.kind : null;
        }
      }
      o.room = { kind: pt ? pt.room : place.room.kind, index: pt ? (pt.roomIndex | 0) : 0 }; o.pointId = pt ? pt.id : undefined; o.yaw = yaw;
    } else {
      const pts = this._tourPts(place.entry), [lx, lz] = worldToLocal(this.bId, P.pos.x, P.pos.z);
      let pt = pts[0], bd = Infinity;
      if (place.exact) for (const q of pts) { const d = Math.hypot(q.pos[0] - lx, q.pos[1] - lz); if (d < bd) { bd = d; pt = q; } }
      entry.dist = place.exact && pt ? +bd.toFixed(3) : null;
      o.room = place.scene; o.pointId = pt ? pt.id : undefined; o.yaw = wrapPi(P.yaw - BUILDINGS[this.bId].rotY); o.corridorSample = place.scene === 'corridor' && !place.exact;
    }
    entry.pointId = o.pointId; entry.yaw = o.yaw;
    await this._fade(true);
    const host = document.createElement('div'); host.className = 'vw-pano';
    this.root.appendChild(host);
    this.keys.clear(); this.pad = { u: 0, d: 0, l: 0, r: 0 }; this.glide = null; P.vel.set(0, 0, 0);
    this._setPopover(false); this._hideUnitCard();
    const pano = this._pano = { host, handle: null, back, entry, place };
    this._tourLog = { open: entry, close: null };
    this.root.classList.add('pano'); this._renderModes();
    try {
      pano.handle = await open(host, { ...o,
        onExit: () => { this._closePano(null, { exit: true }); },                 // ✕ in the viewer = leave the walkthrough
        onSwitchTo3D: st => { this._closePano(st || null); },
        onReserve: id => { this._closePano(null).then(() => this.opts.onReserve && this.opts.onReserve(id || unit.id)); },
      });
      if (this._pano !== pano) { try { pano.handle && pano.handle.dispose && pano.handle.dispose(); } catch { /* closed meanwhile */ } }
      else if (!pano.handle || pano.handle.ok === false) { await this._closePano(null, { restore: true }); this._soonTip(); }
    } catch (e) {
      console.warn('[walk] openPanoTour failed', e);
      this._panoFailed = true; await this._closePano(null, { restore: true }); this._soonTip();
    } finally { this._panoBusy = false; this._fade(false); }
  }
  // 360° → live 3D (the pill, or the viewer itself). `state` = the viewer's state; without one it is asked for it.
  async _closePano(state, { exit = false, restore = false } = {}) {
    const p = this._pano; if (!p) return;
    this._pano = null;
    let s = state && typeof state === 'object' ? state : null;
    if (!s && !restore && p.handle && typeof p.handle.getState === 'function') { try { s = p.handle.getState(); } catch { /* optional */ } }
    await this._fade(true);
    for (const fn of ['dispose', 'close', 'destroy']) { if (p.handle && typeof p.handle[fn] === 'function') { try { p.handle[fn](); } catch (e) { console.warn(e); } break; } }
    p.host.remove();
    this.root.classList.remove('pano');
    this.clock.getDelta();
    if (exit) { this._renderModes(); this._fade(false); return this.opts.onExit && this.opts.onExit(); }
    let how = 'restored';
    try {
      if (s && !restore) {
        // design and light chosen IN the viewer come along (a style / mode it merely fell back to does not)
        if (TIME_MODES.includes(s.mode) && s.mode !== this.envMode && s.mode !== s.mode0) this.setTimeMode(s.mode);
        if (s.styleId && s.styleId !== this.styleId && s.styleId !== s.style0 && OFFERED.includes(s.styleId)) await this.setStyle(s.styleId);
        how = await this._arriveFromTour(s, p);
      } else {
        const b = p.back;
        if (b.floor !== this.floor || b.bId !== this.bId) await this._setFloor(b.bId, b.floor);
        this._place(b.pos, b.yaw, b.pitch);
      }
    } catch (e) { console.warn('[walk] 360° hand-over', e); }
    this.player.eye = this.mode === '360' ? EYE_360 : EYE;
    this._lastPlace = null;
    if (this._tourLog) {
      const P = this.player, uv = this._unitUV(P.pos), [lx, lz] = worldToLocal(this.bId, P.pos.x, P.pos.z);
      this._tourLog.close = { how, scene: s && (s.scene || (s.frame === 'building' ? 'commons' : 'apt')), pointId: s && s.pointId, yawPano: s && s.yaw, yawLive: P.yaw,
        dist: !s ? null : s.frame === 'building' ? +Math.hypot(lx - s.x, lz - s.z).toFixed(3) : uv && how === 'exact' ? +Math.hypot(uv.u - s.u, uv.v - s.v).toFixed(3) : null };
    }
    this._renderModes(); this._updateHud(true);
    this._fade(false);
  }
  // Put the walker where a 360° state says: 'exact' (the panorama point's own position and view), 'room' (sample
  // layout: same kind of room, view kept relative to the window wall) or 'place' (a common area of another plate).
  async _arriveFromTour(s, p = null) {
    const unit = this.unit, back = p && p.back;
    // opened on a floor whose lift hall is only a SAMPLE of the rendered one (another plate): back where the visitor
    // stood, turned by as much as they turned in the panorama
    if (p && p.place && p.place.scene !== 'apt' && !p.place.exact && s.frame === 'building' && s.scene === p.place.scene) {
      if (back.floor !== this.floor || back.bId !== this.bId) await this._setFloor(back.bId, back.floor);
      this._place(back.pos, back.yaw + wrapPi(s.yaw - p.entry.yaw), isFinite(s.pitch) ? Math.max(-0.6, Math.min(0.6, s.pitch)) : back.pitch);
      return 'place';
    }
    if (s.frame === 'building') {
      const bId = s.building;
      if (!BUILDINGS[bId] || bId !== unit.building) { await this._goto(isGround(s.floor) ? 'lobby' : 'corridor', { instant: true }); return 'place'; }
      let fl = null;
      if (s.scene === 'lobby' || isGround(s.floor)) fl = s.floor;
      else {
        const pl = plateOf(bId, s.floor), same = f => f >= 1 && !!pl && plateOf(bId, f) === pl;
        fl = back && back.bId === bId && !isGround(back.floor) && same(back.floor) ? back.floor : same(unit.floor) ? unit.floor : null;
      }
      if (fl == null) { await this._goto('corridor', { instant: true }); return 'place'; }
      await this._placeFromPano({ ...s, floor: fl });
      return 'exact';
    }
    if (!isFinite(s.u) || !isFinite(s.v)) { await this._goto('apartment', { instant: true }); return 'place'; }
    if (!s.type || s.type === unit.type) { await this._placeFromPano({ ...s, unitId: unit.id }); return 'exact'; }
    // a sample layout's panorama: its coordinates mean nothing in this flat
    if (this.floor !== unit.floor || this.bId !== unit.building) await this._setFloor(unit.building, unit.floor);
    const pr = this._typeRoomAt(s.type, s.u, s.v), kind = (pr && pr.kind) || (s.room && s.room.kind) || 'living';
    const idx = pr ? Math.max(0, this._typeRooms(s.type).filter(r => r.kind === kind).indexOf(pr)) : 0;
    const same = (this.rooms || []).filter(r => r.kind === kind && !r.detached);
    const stay = back && back.room && back.room.kind === kind && p.entry && p.entry.pointId === s.pointId && back.floor === this.floor && back.bId === this.bId;
    const r = stay ? back.room : same[Math.min(idx, same.length - 1)] || (OUTDOOR.has(kind) ? (this.rooms || []).find(x => OUTDOOR.has(x.kind) && !x.detached) : null) || (this.rooms || []).find(x => x.kind === 'living') || (this.rooms || [])[0];
    if (!r) { await this._goto('apartment', { instant: true }); return 'place'; }
    const rel = pr ? wrapPi(s.yaw - this._lookYaw(s.type, pr, [s.u, s.v])) : 0;
    let pos, at;
    if (stay) { pos = back.pos.clone(); const uv = this._unitUV(pos) || { u: r.center[0], v: r.center[1] }; at = [uv.u, uv.v]; }
    else {
      at = r.stand || r.center; pos = this._unitPoint(at[0], at[1]);
      const fy = this._floorAt(pos.x, pos.y + 0.3, pos.z, this._near(this.floors, pos, 2)); if (fy !== null) pos.y = fy;
      const [fx, fz] = this._freeSpot(pos.x, pos.y, pos.z, 1.0, 0.02); pos.x = fx; pos.z = fz;
    }
    const yaw = this._lookYaw(unit.type, r, at) + rel + unitYaw(unit) + BUILDINGS[unit.building].rotY;
    this._place(pos, yaw, isFinite(s.pitch) ? Math.max(-0.6, Math.min(0.6, s.pitch)) : -0.04);
    if (OUTDOOR.has(r.kind)) this._openBalconyDoorAt(pos, r);
    return 'room';
  }
  // Put the walker at a panorama point (position + view yaw): unit-local u, v in the right apartment, or
  // building-local x, z on a common floor.
  async _placeFromPano(s) {
    const pitch = isFinite(s.pitch) ? Math.max(-0.6, Math.min(0.6, s.pitch)) : -0.04;
    if (s.frame === 'building' && isFinite(s.x) && isFinite(s.z) && BUILDINGS[s.building || this.bId]) {   // commons panoramas
      const bId = s.building || this.bId, fl = isFinite(s.floor) ? s.floor : this.floor;
      if (this.floor !== fl || this.bId !== bId) await this._setFloor(bId, fl);
      const [wx, wz] = localToWorldXZ(bId, s.x, s.z), pos = new THREE.Vector3(wx, floorY(bId, fl), wz);
      const fy = this._floorAt(pos.x, pos.y + 0.3, pos.z, this._near(this.floors, pos, 2)); if (fy !== null) pos.y = fy;
      const [fx, fz] = this._freeSpot(pos.x, pos.y, pos.z, 1.0, 0.02); pos.x = fx; pos.z = fz;
      this._place(pos, isFinite(s.yaw) ? s.yaw + BUILDINGS[bId].rotY : this.player.yaw, pitch);
      this._lastPlace = null;
      return;
    }
    if (!isFinite(s.u) || !isFinite(s.v)) return;
    let unit = (s.unitId && unitById(s.unitId)) || this.unit;
    if (unit !== this.unit) {
      const e = this.loaded.get(unit.id);
      if (e) this._setCurrent(e, { quiet: true });
      else if (unit.building === this.bId && unit.floor === this.floor) { const n = this._loadApt(unit); this._evict(n); this._setCurrent(n, { quiet: true }); }
      else unit = this.unit;
    }
    if (this.floor !== unit.floor || this.bId !== unit.building) await this._setFloor(unit.building, unit.floor);
    const [x, z] = unitToWorld(unit, s.u, s.v);
    const pos = new THREE.Vector3(x, floorY(unit.building, unit.floor), z);
    const fy = this._floorAt(pos.x, pos.y + 0.3, pos.z, this._near(this.floors, pos, 2));
    if (fy !== null) pos.y = fy;
    const [fx, fz] = this._freeSpot(pos.x, pos.y, pos.z, 1.0, 0.02); pos.x = fx; pos.z = fz;
    const yaw = isFinite(s.yaw) ? s.yaw + unitYaw(unit) + BUILDINGS[unit.building].rotY : this.player.yaw;
    this._place(pos, yaw, pitch);
    const r = this._currentRoom(); if (r && OUTDOOR.has(r.kind)) this._openBalconyDoorAt(pos, r);
    this.player.eye = this.mode === '360' ? EYE_360 : EYE;
    this._lastPlace = null;
  }

  // ======================= actions (doors, lifts) =======================
  _pickAt(clientX, clientY, forFloor = false) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = this._ray; ray.setFromCamera(ndc, this.camera);
    const origin = ray.ray.origin.clone(), dir = ray.ray.direction.clone();
    const objs = new Set();
    const near = (l, rr) => this._near(l, origin, rr).forEach(o => objs.add(o));
    this._solidsNear(origin, 12, this.player.pos).forEach(o => objs.add(o)); near(this.floors, forFloor ? 40 : 12); this.actions.forEach(a => a.o.parent && objs.add(a.o));
    const hits = this._cast([...objs], origin, dir, forFloor ? 40 : 12);
    if (!hits.length) return null;
    // Wall-mounted controls (call plates, keys) sit within millimetres of wall colliders: an action hit just behind
    // the first surface still wins.
    for (const h of hits) { if (h.distance - hits[0].distance > 0.05) break; if (this._actionOf(h)) return h; }
    // An open sliding balcony door is parked over its fixed neighbour pane: seen from the room the leaf is behind that
    // glass, so a tap on the pane reaches the leaf (to close it).
    if (!forFloor) for (const h of hits) { if (h.distance - hits[0].distance > 0.3) break; if (h.object.userData.balconyDoor) return h; }
    return hits[0];
  }
  _actionOf(hit) {
    if (!hit) return null;
    let o = hit.object;
    while (o) { if (o.userData && o.userData.action) return { action: o.userData.action, obj: o, hit }; o = o.parent; }
    return null;
  }

  async _doAction(a) {
    const act = a.action;
    if (act.type === 'aptDoor' && act.part === 'balconyDoor') return this._tapBalconyDoor(a);
    if (act.type === 'aptDoor' && act.part === 'remote') { this._click?.(0.3); const H = await this._homeMedia(); if (H && H.inside) H.openRemote(a.obj); return; }   // V19: pick up the TV remote
    if (act.type === 'aptDoor' && act.part === 'tv') { this._click?.(0.3); const H = await this._homeMedia(); if (H && H.inside) return H.tapTv(a.obj); return this._toggleDoor(a.obj); }   // V18: the TV takes / gives back the sound
    if (act.type === 'aptDoor') return act.part ? (this._click?.(0.35), this._toggleDoor(a.obj)) : this._onAptDoor(act.unitId, a.obj);
    if (act.type === 'sofaBed') return this._sofaToggle(act.unitId);
    if (act.type === 'doorbell') return this._ringBell(a);
    if (act.type === 'aptMonitor') return this._monitorOpen(act.unitId);
    if (act.type === 'intercom') return this._icShow(act);
    if (act.type === 'liftCall') return this._callLift(act.stair, act.building, a.obj, a.hit && a.hit.object, a.hit);
    if (act.type === 'liftButton') return this._pressLiftButton(act.floor, act);
    if (act.type === 'liftDoor') return this._liftDoorKey(act);
    if (act.type === 'liftAlarm') return this._liftAlarm(act);
    if (act.type === 'concierge') { const cg = ((this.commons && this.commons.concierges) || []).find(c => c.group === a.obj); if (cg) { this._click(0.35); return this._cgShow(cg, { auto: false }); } return; }
    if (typeof act.onClick === 'function') return act.onClick();
  }

  // Any apartment door on the corridor: loaded → swing it; not loaded → build that apartment behind it, then swing it open.
  async _onAptDoor(unitId, obj) {
    if (this.riding) return;
    const e = unitId && this.loaded.get(unitId);
    if (e) {
      const leaf = e.apt.doorLeaf || obj;
      const opening = !leaf.userData._open;
      if (opening) this._click(0.5);
      await this._toggleDoor(leaf);
      if (opening && e.apt !== this.apt) this._setCurrent(e);
      return;
    }
    const unit = unitId && unitById(unitId);
    if (!unit) return this._toggleDoor(obj);
    if (unit.building !== this.bId || unit.floor !== this.floor) return;   // doors of other floors are irrelevant
    return this._openNeighbour(unit, obj);
  }

  async _openNeighbour(unit, leaf) {
    if (this._opening) return;
    this._opening = unit.id;
    this._click(0.5);
    const stop = this._shimmer(leaf);
    try {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 90))));   // let the shimmer show before the sync build
      if (this.disposed) return;
      const e = this._loadApt(unit);
      this._evict(e);
      try { if (this.renderer.compile) this.renderer.compile(e.apt.group, this.camera, this.scene); } catch { /* optional warm-up */ }
      stop();
      this._setCurrent(e);
      if (e.apt.doorLeaf) await this._toggleDoor(e.apt.doorLeaf, true);
      if (e.apt.doorLeaf) e.apt.doorLeaf.userData._autoDone = true;
    } catch (err) { console.warn('[walk] open neighbour', err); stop(); }
    finally { this._opening = null; }
  }

  // Subtle gold shimmer on a corridor door leaf while its apartment is being built.
  _shimmer(leaf) {
    if (!leaf || !leaf.material || Array.isArray(leaf.material)) return () => {};
    const orig = leaf.material, m = orig.clone();
    m.emissive = new THREE.Color(0xe6c987); m.emissiveIntensity = 0;
    leaf.material = m; leaf.userData._baseMat = orig;   // V20: the flat's leaf is dressed in `orig`, never in this clone
    let alive = true;
    const t0 = performance.now();
    const step = () => { if (!alive) return; const t = (performance.now() - t0) / 1000; m.emissiveIntensity = 0.12 + 0.12 * Math.sin(t * 9); requestAnimationFrame(step); };
    step();
    return () => { if (!alive) return; alive = false; leaf.material = orig; delete leaf.userData._baseMat; m.dispose(); };
  }

  _fillUnitCard(u) {
    const T = TYPES[u.type] || {};
    this.el.u1.textContent = (this.i18n && typeof this.i18n.unitLabel === 'function' && this.i18n.unitLabel(u)) || unitLabel(u);
    this.el.u2.innerHTML = '';
    const avail = !u.status || u.status === 'available';
    const parts = [];
    if (T.rooms) parts.push(['span', `${T.rooms} ${this.t('walk.roomsN')}`]);
    if (T.total) parts.push(['span', this._area(T.total)]);
    const pr = avail ? (u.price ? money(u.price) : '') : this.t('walk.status.' + u.status, u.status);
    if (pr) parts.push(['b', pr]);
    parts.forEach(([tag, txt], i) => {   // each part is bidi-isolated so "61 m²" / "1 794 000 ₴" never get reordered in RTL
      if (i) this.el.u2.append(document.createTextNode(' · '));
      const el = document.createElement(tag); el.textContent = txt; el.style.unicodeBidi = 'isolate'; el.dir = 'auto'; this.el.u2.append(el);
    });
    this.el.ureserve.style.display = avail ? '' : 'none';
  }
  // "34,50 м²" in uk (decimal comma), "34.50 m²" elsewhere — the printed total area of the plans
  _area(n) { const cyr = String(this.lang).slice(0, 2) === 'uk'; return cyr ? `${n.toFixed(2).replace('.', ',')} м²` : `${n.toFixed(2)} m²`; }
  _showUnitCard(u, ms = 7000) {
    if (!this.el || !u) return;
    this._cardUnit = u; this._fillUnitCard(u);
    this.el.toast.classList.remove('show');
    this.el.ucard.classList.add('show');
    this._poke();
    clearTimeout(this._cardT); this._cardT = setTimeout(() => this._hideUnitCard(), ms);
  }
  _hideUnitCard() { if (!this.el) return; clearTimeout(this._cardT); this.el.ucard.classList.remove('show'); }

  // ---- small UI sounds (WebAudio, only after a user gesture) ----
  _audio() {
    try {
      const ua = navigator.userActivation; if (ua && !ua.hasBeenActive) return null;
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
      this._ac = this._ac || new AC();
      if (this._ac.state === 'suspended') this._ac.resume().catch(() => {});
      return this._ac;
    } catch { return null; }
  }
  _click(vol = 1) {   // soft mechanical key click
    const ac = this._audio(); if (!ac) return;
    try {
      const t = ac.currentTime + 0.005, n = Math.floor(ac.sampleRate * 0.03), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n * 0.12));
      const src = ac.createBufferSource(); src.buffer = buf;
      const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2600; f.Q.value = 1.4;
      const g = ac.createGain(); g.gain.value = 0.22 * vol;
      src.connect(f).connect(g).connect(ac.destination); src.start(t);
      const o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.value = 1850;
      og.gain.setValueAtTime(0.04 * vol, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      o.connect(og).connect(ac.destination); o.start(t); o.stop(t + 0.08);
    } catch { /* optional */ }
  }
  _bell() {
    const ac = this._audio(); if (!ac) return;
    try {
      const t0 = ac.currentTime + 0.01;
      for (let i = 0; i < 6; i++) {
        const o = ac.createOscillator(), g = ac.createGain(); o.type = 'triangle'; o.frequency.value = 2100;
        const t = t0 + i * 0.16; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.14);
        o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.15);
      }
    } catch { /* optional */ }
  }

  // ======================= doorbells, door-entry monitor, entrance intercom =======================
  _sfx(k, n) { const l = (this._sfxLog ||= []); l.push({ k, n, t: this._ac ? +this._ac.currentTime.toFixed(3) : 0 }); if (l.length > 40) l.shift(); }
  // One enveloped oscillator → destination node; returns the node count (for the sound log)
  _osc(ac, out, type, f, t, dur, vol, a = 0.008) {
    const o = ac.createOscillator(), g = ac.createGain(); o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + a); g.gain.exponentialRampToValueAtTime(0.0004, t + dur);
    o.connect(g).connect(out); o.start(t); o.stop(t + dur + 0.05);
  }
  _dingDong() {   // two struck chime bars a major third apart (E5 → C5), each with a few inharmonic partials
    const ac = this._audio(); if (!ac) return 0;
    try {
      const t0 = ac.currentTime + 0.03, out = ac.createGain(); out.gain.value = 0.85; out.connect(ac.destination);
      for (const [f, dt] of [[659.25, 0], [523.25, 0.44]]) for (const [mul, vol, dec] of [[1, 0.17, 1.6], [2, 0.05, 0.95], [2.76, 0.03, 0.5], [5.4, 0.012, 0.22]]) this._osc(ac, out, 'sine', f * mul, t0 + dt, dec, vol);
      this._sfx('dingdong', 16);
    } catch { /* optional */ }
    return 1500;
  }
  _icKeyTone(d) {   // DTMF pair of the key
    const ac = this._audio(); if (!ac) return;
    try {
      const i = '123456789*0#'.indexOf(String(d)), t = ac.currentTime + 0.005;
      const lo = [697, 770, 852, 941][i < 0 ? 3 : (i / 3) | 0], hi = [1209, 1336, 1477][i < 0 ? 1 : i % 3];
      for (const f of [lo, hi]) this._osc(ac, ac.destination, 'sine', f, t, 0.11, 0.035, 0.004);
      this._sfx('key', 4);
    } catch { /* optional */ }
  }
  _icRing(bursts = 2) {   // ringback tone: 425 Hz bursts
    const ac = this._audio(), on = 0.85, gap = 0.5; if (!ac) return bursts * (on + gap) * 1000;
    try {
      const t0 = ac.currentTime + 0.05;
      for (let i = 0; i < bursts; i++) {
        const t = t0 + i * (on + gap), g = ac.createGain();
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.055, t + 0.03); g.gain.setValueAtTime(0.055, t + on - 0.05); g.gain.linearRampToValueAtTime(0, t + on);
        g.connect(ac.destination);
        for (const f of [425, 850.6]) { const o = ac.createOscillator(), og = ac.createGain(); o.type = 'sine'; o.frequency.value = f; og.gain.value = f > 500 ? 0.18 : 1; o.connect(og).connect(g); o.start(t); o.stop(t + on + 0.02); }
      }
      this._sfx('ring', bursts * 5);
    } catch { /* optional */ }
    return bursts * (on + gap) * 1000;
  }
  _icAnswer() {   // pick-up: two rising notes
    const ac = this._audio(); if (!ac) return;
    try { const t = ac.currentTime + 0.02; this._osc(ac, ac.destination, 'sine', 784, t, 0.2, 0.06); this._osc(ac, ac.destination, 'sine', 1046.5, t + 0.14, 0.34, 0.06); this._sfx('answer', 4); } catch { /* optional */ }
  }
  _icBuzz(k = 1) {   // door-strike buzz: mains-hum sawtooth through a low-pass, with a clack at each end
    const ac = this._audio(); if (!ac) return;
    try {
      const t = ac.currentTime + 0.02, dur = 1.1 * k, g = ac.createGain(), lp = ac.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 1100; lp.Q.value = 0.8;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06, t + 0.015); g.gain.setValueAtTime(0.06, t + dur - 0.03); g.gain.linearRampToValueAtTime(0, t + dur);
      lp.connect(g).connect(ac.destination);
      for (const [type, f] of [['sawtooth', 100], ['square', 200.7]]) { const o = ac.createOscillator(), og = ac.createGain(); o.type = type; o.frequency.value = f; og.gain.value = type === 'square' ? 0.35 : 1; o.connect(og).connect(lp); o.start(t); o.stop(t + dur + 0.02); }
      for (const tt of [t, t + dur]) this._osc(ac, ac.destination, 'triangle', 180, tt, 0.07, 0.07, 0.002);
      this._sfx('buzz', 8);
    } catch { /* optional */ }
  }
  _icError() {
    const ac = this._audio(); if (!ac) return;
    try { const t = ac.currentTime + 0.01; for (const dt of [0, 0.17]) this._osc(ac, ac.destination, 'square', 233, t + dt, 0.13, 0.03); this._sfx('error', 4); } catch { /* optional */ }
  }

  // Tap on a bell push (one InstancedMesh per floor): press it, chime, and after a beat the door opens as on a door tap.
  _ringBell(a) {
    const ids = a.obj.userData.bellUnits, i = a.hit ? a.hit.instanceId : null;
    const unitId = ids && i != null ? ids[i] : null;
    if (unitId) return this._pressBell(unitId);
  }
  async _pressBell(unitId) {
    if (this.riding || this._bellBusy) return;
    this._bellBusy = unitId;
    try {
      const c = this.commons, u = unitById(unitId);
      this._click(0.6);
      if (c && c.bells) c.bells.press(unitId, 1100);
      this._dingDong();
      this._monitorRing(unitId);
      if (u) this._toast(this.t('walk.bell.ring').replace('{n}', u.apNo), 1900);
      await this._sleep(1150);
      if (this.disposed || this.riding) return;
      const e = this.loaded.get(unitId);
      if (e) { const leaf = e.apt.doorLeaf; if (leaf && !leaf.userData._open) await this._onAptDoor(unitId, leaf); return; }
      const leaf = this.commons && this.commons.leafOf ? this.commons.leafOf(unitId) : null;
      if (!leaf) return;
      await this._onAptDoor(unitId, leaf);
      this._monitorRing(unitId, 2600);   // the apartment behind the door has just been built: its monitor is still ringing
    } finally { this._bellBusy = null; }
  }
  // The video monitor on the hall wall by the entrance door of a loaded apartment (shared parts, see monitorParts).
  _addMonitor(e) {
    try {
      const M = monitorParts(), u = e.unit, apt = e.apt, P = apt.plan || {};
      const ul = P.ul ?? 0.1, vc = P.vc ?? 0.15, du = P.doorU ?? (apt.entrance && apt.entrance.u) ?? u.door.u;
      // free stretch of the corridor wall on the latch side: between the hall wardrobe / laundry tower and the architrave
      const gap = du - 0.5 - ul, left = ul + (gap >= 0.62 ? 0.66 : 0.02), right = du - 0.6;
      const h = new THREE.Group(); h.name = 'walk-door-monitor';
      h.position.copy(apt.group.position); h.rotation.y = apt.group.rotation.y;
      const g = new THREE.Group();
      if (right - left >= 0.32) g.position.set(Math.max(left + 0.14, right - 0.17), 1.43, vc + 0.001);
      else { g.position.set(ul + 0.001, 1.43, vc + (gap >= 0.62 ? 0.7 : 0.42)); g.rotation.y = Math.PI / 2; }   // no room there: the party wall
      const body = new THREE.Mesh(M.body, M.shell), face = new THREE.Mesh(M.face, M.idle);
      face.userData.action = { type: 'aptMonitor', unitId: u.id };
      g.add(body, face); h.add(g); this.scene.add(h); h.updateMatrixWorld(true);
      this._register(h, e.src);
      let timer = 0;
      e.monitor = {
        group: h, face,
        ring: (ms = 2600) => { face.material = M.ring; clearTimeout(timer); timer = setTimeout(() => { face.material = M.idle; }, ms); },
        dispose: () => { clearTimeout(timer); if (h.parent) h.parent.remove(h); },
      };
    } catch (err) { console.warn('[walk] door monitor', err); }
  }
  _monitorRing(unitId, ms) { const e = this.loaded.get(unitId); if (e && e.monitor) e.monitor.ring(ms); }
  async _monitorOpen(unitId) {   // the "door" key of the monitor releases the entrance door
    const e = this.loaded.get(unitId); if (!e) return;
    this._click(0.5); this._icBuzz(0.4);
    const leaf = e.apt.doorLeaf;
    if (leaf && !leaf.userData._open) { this._toast(this.t('walk.mon.open'), 1500); await this._toggleDoor(leaf, true); }
  }

  // ---- entrance video intercom (commons.intercoms; tap → HUD dialog)
  _icUnits(bId) {
    const m = (this._icMaps ||= {});
    if (!m[bId]) { const map = new Map(); for (const u of UNITS) if (u.building === bId) map.set(String(u.apNo), u); m[bId] = map; }
    return m[bId];
  }
  _icShow(act) {
    if (!this.el || this.riding || this.drive) return;
    if (!this.el.ic) {
      const d = document.createElement('div'); d.className = 'vw-cg vw-ic vw-panel'; d.setAttribute('role', 'dialog');
      d.innerHTML = `<div class="hd"><span class="av" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#e6c987" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"><rect x="6.5" y="2.5" width="11" height="19" rx="2"/><circle cx="12" cy="6.6" r="1.6"/><rect x="9" y="10" width="6" height="3.6" rx=".6"/><path d="M9.3 16.4h.1M12 16.4h.1M14.7 16.4h.1M9.3 18.8h.1M12 18.8h.1M14.7 18.8h.1"/></svg></span>
        <div class="who"><b></b><span></span></div><button class="ib" data-ic="close">✕</button></div><div class="body"></div>`;
      this.el.hud.appendChild(d); this.el.ic = d;
    }
    this._click(0.4);
    if (this._cgOpen) this._cgClose();
    this._ic = { bId: act.building, stair: act.stair, num: '', view: 'pad', unit: null, err: false, tok: 0 };
    this._icOpen = true;
    this._icRender();
    this.el.ic.classList.add('show');
  }
  _icClose() {
    this._icOpen = false;
    if (this._ic) this._ic.tok++;
    if (this.el && this.el.ic) this.el.ic.classList.remove('show');
  }
  _icUnitLine(u) { return `${u.apNo} · ${this._floorName(u.floor)}`; }
  _icRender() {
    const d = this.el && this.el.ic, ic = this._ic; if (!d || !ic) return;
    const t = k => this.t('walk.ic.' + k), esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    d.dir = this.dir; d.lang = this.lang; d.setAttribute('aria-label', t('title'));
    d.querySelector('.who b').textContent = t('title');
    d.querySelector('.who span').textContent = this._bName(ic.bId);
    const x = d.querySelector('[data-ic=close]'); x.title = t('close'); x.setAttribute('aria-label', t('close'));
    const body = d.querySelector('.body'), map = this._icUnits(ic.bId), mine = this.unit && this.unit.building === ic.bId ? this.unit : null;
    if (ic.view === 'calling') {
      body.innerHTML = `<div class="disp calling">${ic.unit ? esc(ic.unit.apNo) : '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M5 17a7 7 0 0 1 14 0z"/><path d="M3.5 19.5h17M12 10V8"/></svg>'}</div>
        <div class="info" aria-live="polite">${esc(ic.unit ? t('calling').replace('{n}', ic.unit.apNo) : t('callingCg'))}</div>
        <div class="acts"><button class="wide" data-ic="again">${esc(t('close'))}</button></div>`;
      return;
    }
    if (ic.view === 'answered') {
      const u = ic.unit;
      body.innerHTML = `<div class="disp ok">✓ ${esc(u.apNo)}</div>
        <p class="msg" aria-live="polite">${esc(t('answer').replace('{n}', u.apNo))}</p>
        <div class="acts"><button class="pri" data-ic="go" style="grid-column:1/-1"><i>⌂</i><span>${esc(t('goApt'))}<small>${esc(this._icUnitLine(u))}</small></span></button>
        <button data-ic="enter"><i>⇥</i><span>${esc(t('enter'))}</span></button><button data-ic="again"><i>#</i><span>${esc(t('again'))}</span></button>
        <button class="wide" data-ic="close">${esc(t('close'))}</button></div>`;
      return;
    }
    const hit = ic.num ? map.get(ic.num) : null, nos = [...map.keys()].map(Number);
    const info = hit ? ['ok', this._icUnitLine(hit)] : ic.err && ic.num ? ['err', t('none').replace('{n}', ic.num)] : ['', t('range').replace('{a}', Math.min(...nos)).replace('{b}', Math.max(...nos))];
    const here = [...map.values()].sort((a, b) => a.apNo - b.apNo);   // one entrance per tower: every flat of the building
    body.innerHTML = `<div class="disp${ic.num ? '' : ' empty'}">${esc(ic.num || t('prompt'))}</div>
      <div class="info ${info[0]}" aria-live="polite">${esc(info[1])}</div>
      <div class="lst"><span>${esc(t('stair'))}</span>${here.map(u => `<button data-ic="u" data-n="${u.apNo}"${u === mine ? ' class="mine"' : ''}>${u.apNo}</button>`).join('')}</div>
      <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-ic="d" data-n="${n}">${n}</button>`).join('')}
        <button class="del" data-ic="del" aria-label="${esc(t('del'))}" title="${esc(t('del'))}">⌫</button><button data-ic="d" data-n="0">0</button>
        <button class="call" data-ic="call" aria-label="${esc(t('call'))}" title="${esc(t('call'))}"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.6 3.2 9 3l1.5 4.2-1.9 1.5a11 11 0 0 0 6.7 6.7l1.5-1.9L21 15l-.2 2.4a3.4 3.4 0 0 1-3.6 3.2C10 20 4 14 3.4 6.8a3.4 3.4 0 0 1 3.2-3.6z"/></svg></button></div>
      <div class="acts">${mine ? `<button data-ic="mine"><i>⌂</i><span>${esc(t('mine'))}<small>${esc(mine.apNo)}</small></span></button>` : ''}
        <button data-ic="cg"${mine ? '' : ' style="grid-column:1/-1"'}><i>✦</i><span>${esc(t('concierge'))}</span></button>
        <button class="wide" data-ic="close">${esc(t('close'))}</button></div>`;
    const lst = body.querySelector('.lst'), cur = lst.querySelector(ic.num ? `[data-n="${ic.num}"]` : '.mine');   // keep the typed / own number in view (LTR and RTL)
    if (cur) { const a = cur.getBoundingClientRect(), r = lst.getBoundingClientRect(); lst.scrollLeft += a.left + a.width / 2 - r.left - r.width / 2; }
  }
  async _icAction(k, b) {
    const ic = this._ic; if (!ic) return;
    if (k === 'close') { this._click(0.3); return this._icClose(); }
    if (k === 'd') { if (ic.num.length < 3) ic.num += b.dataset.n; ic.err = false; this._icKeyTone(b.dataset.n); return this._icRender(); }
    if (k === 'del') { ic.num = ic.num.slice(0, -1); ic.err = false; this._click(0.3); return this._icRender(); }
    if (k === 'u') { ic.num = String(b.dataset.n); ic.err = false; this._icKeyTone('#'); return this._icRender(); }
    if (k === 'again') { this._click(0.3); ic.tok++; ic.view = 'pad'; ic.num = ''; ic.unit = null; ic.err = false; return this._icRender(); }
    if (k === 'mine' && this.unit) ic.num = String(this.unit.apNo);
    if (k === 'call' || k === 'mine') {
      const u = this._icUnits(ic.bId).get(ic.num);
      if (!u) { ic.err = true; this._icError(); return this._icRender(); }
      return this._icCall(u);
    }
    if (k === 'cg') return this._icCall(null);
    if (k === 'enter') { this._click(0.3); this._icClose(); return this._walkIn(ic.bId, ic.stair); }
    if (k === 'go') { this._click(0.3); return this._icGoApt(); }
  }
  // Ring an apartment (or the concierge when unit is null): ringback → pick-up → door-strike buzz → the lobby doors open.
  async _icCall(unit) {
    const ic = this._ic, tok = ++ic.tok, stale = () => this.disposed || !this._icOpen || ic !== this._ic || ic.tok !== tok;
    ic.view = 'calling'; ic.unit = unit; this._icRender();
    this._icKeyTone('#');
    await this._sleep(260); if (stale()) return;
    await this._sleep(this._icRing(unit ? 2 : 1)); if (stale()) return;
    this._icAnswer();
    await this._sleep(520); if (stale()) return;
    this._icBuzz();
    this._releaseEntrance(ic.bId, ic.stair);
    if (unit) { ic.view = 'answered'; return this._icRender(); }
    this._icClose();
    const cg = ((this.commons && this.commons.concierges) || [])[0];
    if (cg) this._cgShow(cg, { auto: false, stair: ic.stair });
  }
  _releaseEntrance(bId, stair) {
    (this._entryOpen ||= {})[bId + ':' + stair] = performance.now();
    const c = this.commons, rec = c && c.bId === bId && (c.intercoms || []).find(i => i.stair === stair);
    if (rec) rec.setOpen(true);
  }
  // Walk the visitor from the forecourt through the (released) lobby doors into the lobby.
  async _walkIn(bId, stair) {
    const c = coresOf(bId, 1)[0]; if (!c || !c.entrance || !c.entranceNormal || this.riding || this.busy) return;
    const P = this.player, [ex, ez] = c.entrance, [nx, nz] = c.entranceNormal;   // n points outward
    const pts = [[ex + nx * 0.9, ez + nz * 0.9], [ex - nx * 2.7, ez - nz * 2.7]].map(([x, z]) => localToWorldXZ(bId, x, z));
    this._releaseEntrance(bId, stair);
    this.busy = true; this.glide = null;
    try {
      await this._sleep(380);   // the leaves start to slide
      for (const [x, z] of pts) {
        const from = P.pos.clone(), L = Math.hypot(x - from.x, z - from.z); if (L < 0.05) continue;
        const fy = P.yaw, ty = fy + wrapPi(yawFromDir(x - from.x, z - from.z) - fy);
        await tween(Math.min(2600, Math.max(520, L * 560)), k => { P.pos.x = from.x + (x - from.x) * k; P.pos.z = from.z + (z - from.z) * k; P.tYaw = P.yaw = fy + (ty - fy) * Math.min(1, k * 2.2); P.tPitch = P.pitch = P.pitch * (1 - k * 0.5); P.vel.set(0, 0, 0); });
        if (this.disposed) return;
      }
      this._hideFloorsForWalker(true);
    } finally { this.busy = false; }
  }
  // Take the lift of a staircase to another floor: call it, step in, press the key, ride.
  async _rideTo(floor, stair, bId = this.bId) {
    if (this.riding || this.busy) return false;
    if (floor === this.floor) return true;
    await this._callLift(stair, bId);
    let inf = this._carOf(this.player.pos);
    if (!inf && !this.disposed && !this.busy && !this.riding) {
      // V11: _callLift steps in only within 5 m of the doors (a landing call); the car-park lobby spawn and the corridor
      // spot can be farther — walk into the car that answered (doors open, this building) before pressing the key
      const P = this.player.pos, dist = i => { const [x, z] = localToWorldXZ(i.bId, i.door[0], i.door[1]); return Math.hypot(P.x - x, P.z - z); };
      const open = (this.liftInfos || []).filter(i => i.bId === bId && i.lift && i.lift.doorsOpen).sort((a, b) => dist(a) - dist(b))[0];
      if (open && dist(open) < 25) { this.busy = true; this.glide = null; try { await this._walkIntoCar(open); } finally { this.busy = false; } inf = this._carOf(this.player.pos); }
    }
    if (!inf) return false;
    await this._pressKey(inf, floor, { quick: true });
    return this.floor === floor;
  }
  async _icGoApt() {
    const ic = this._ic, u = ic && ic.unit; if (!u) return;
    this._icClose();
    if (this.busy || this.riding || this.drive) return;
    if (this._isOutside()) await this._walkIn(ic.bId, ic.stair);
    if (this.disposed) return;
    if (u.floor !== this.floor || u.building !== this.bId) {
      this._toast(this.t('walk.cg.going'), 2200);
      if (!(await this._rideTo(u.floor, ic.stair, ic.bId))) return;
    }
    await this._goto(u === this.unit ? 'corridor' : { door: u });
    this._toast(this.t('walk.bell.hint'), 2800);
  }
  _intercomTick() {
    if (!this._icOpen) return;
    const ic = this._ic, c = this.commons, rec = c && c.bId === ic.bId && (c.intercoms || []).find(i => i.stair === ic.stair);
    if (!rec || this.riding || this.drive) return this._icClose();
    const [x, z] = localToWorldXZ(ic.bId, rec.x, rec.z), P = this.player.pos;
    if (Math.hypot(P.x - x, P.z - z) > 7) this._icClose();
  }

  _toggleDoor(leaf, open) {
    if (typeof leaf.userData.toggle === 'function') return leaf.userData.toggle(open);
    if (leaf.userData._anim) return;
    const want = open ?? !leaf.userData._open;
    if (want === !!leaf.userData._open) return;
    let pivot = leaf.userData._pivot;
    if (!pivot) {
      // Build a hinge pivot at one vertical edge of the leaf (in its parent's frame) and swing it into the apartment.
      const parent = leaf.parent;
      parent.updateMatrixWorld(true);
      const wb = new THREE.Box3().setFromObject(leaf);
      const inv = new THREE.Matrix4().copy(parent.matrixWorld).invert();
      const lb = new THREE.Box3();
      for (let i = 0; i < 8; i++) lb.expandByPoint(new THREE.Vector3(i & 1 ? wb.max.x : wb.min.x, i & 2 ? wb.max.y : wb.min.y, i & 4 ? wb.max.z : wb.min.z).applyMatrix4(inv));
      const sx = lb.max.x - lb.min.x, sz = lb.max.z - lb.min.z, alongX = sx >= sz;
      const inward = new THREE.Vector3(0, 0, 1);
      if (this.aptGroup) inward.transformDirection(this.aptGroup.matrixWorld); else inward.set(0, 0, 1);
      inward.transformDirection(inv);   // world → parent-local direction
      pivot = new THREE.Object3D(); pivot.name = 'walk-door-hinge';
      if (alongX) pivot.position.set(lb.min.x, 0, (lb.min.z + lb.max.z) / 2); else pivot.position.set((lb.min.x + lb.max.x) / 2, 0, lb.min.z);
      parent.add(pivot); pivot.updateMatrixWorld(true); pivot.attach(leaf);
      leaf.userData._pivot = pivot;
      leaf.userData._angle = alongX ? (inward.z > 0 ? -1 : 1) * 1.62 : (inward.x > 0 ? 1 : -1) * 1.62;
      this._own.push(pivot);
    }
    leaf.userData._anim = true;
    const from = pivot.rotation.y, to = want ? leaf.userData._angle : 0;
    return tween(750, k => { pivot.rotation.y = from + (to - from) * k; pivot.updateMatrixWorld(true); })
      .then(() => { leaf.userData._open = want; leaf.userData._anim = false; });
  }

  _nearestLift(stair, needOpen = false, building = null) {
    const P = this.player.pos;
    let best = null, bd = Infinity;
    for (const inf of this.liftInfos) {
      if (stair != null && inf.stair !== stair) continue;
      if (building && BUILDINGS[building] && inf.bId !== building) continue;
      const [x, z] = localToWorldXZ(inf.bId, inf.door[0], inf.door[1]);
      let d = Math.hypot(P.x - x, P.z - z);
      if (needOpen && !inf.lift.doorsOpen) d += 5;
      if (d < bd) { bd = d; best = inf; }
    }
    return best;
  }
  _carWorld(inf) { const [x, z] = localToWorldXZ(inf.bId, inf.car[0], inf.car[1]); return [x, z]; }
  _carOf(pos) {
    for (const inf of this.liftInfos) {
      const [lx, lz] = worldToLocal(inf.bId, pos.x, pos.z);
      const dx = lx - inf.door[0], dz = lz - inf.door[1];
      const depth = -(dx * inf.n[0] + dz * inf.n[1]);           // metres behind the landing door
      const lat = Math.abs(dx * inf.n[1] - dz * inf.n[0]);
      if (depth > 0.15 && depth < inf.carDepth * 2 && lat < 0.9 && Math.abs(pos.y - floorY(inf.bId, inf.floor)) < 1) return inf;
    }
    return null;
  }

  _infOfAction(act) {
    if (!act) return null;
    return this.liftInfos.find(i => i.core === act.core && i.doorIndex === act.doorIndex && (act.stair == null || i.stair === act.stair) && (act.building == null || i.bId === act.building)) || null;
  }
  _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // Landing call plate (up / down) — V10-lift: the tapped key lights and stays lit until the car is here. The car comes
  // from the floor where it stands (`_shaftAt`: where the visitor left it; a car not used yet waits at floor 1, the second
  // lift of a tower half way up); of the two cars at the plate the one with the shorter trip answers. The landing
  // indicator counts the floors with the arrow, chime, doors open; a visitor still at the doors steps in.
  async _callLift(stair, building, plate, hitObj, hit) {
    const first = this._nearestLift(stair, false, building) || this._nearestLift(stair, false);
    if (!first || this.busy || this.riding) return;
    const P = this.player.pos, dist = i => { const [x, z] = localToWorldXZ(i.bId, i.door[0], i.door[1]); return Math.hypot(P.x - x, P.z - z); };
    const F = liftFloors(first.bId), d0 = dist(first);
    const cost = i => (i.lift.doorsOpen ? -1 : Math.abs(F.indexOf(this._shaftAt(i)) - F.indexOf(i.floor)));
    const inf = this.liftInfos.filter(i => i.bId === first.bId && dist(i) < d0 + 4).sort((a, b) => cost(a) - cost(b) || dist(a) - dist(b))[0] || first;
    const light = plate && plate.userData && typeof plate.userData.light === 'function' ? plate.userData.light : null;
    if (plate && hit && (!hitObj || hitObj === plate)) {   // tapped the plate body → light the key nearest the finger
      let bd = Infinity; const v = new THREE.Vector3();
      for (const c of plate.children) if (c.userData && c.userData.dir) { const d = c.getWorldPosition(v).distanceTo(hit.point); if (d < bd) { bd = d; hitObj = c; } }
    }
    this._click();
    if (light) light(true, hitObj);
    this._liftMusicPrime();                                   // inside the tap: the stream may sound once we step in
    if (this._liftCalling && this._liftCalling.has(inf)) return;   // already on its way
    (this._liftCalling = this._liftCalling || new Set()).add(inf);
    try {
      const from = this._shaftAt(inf);
      if (!inf.lift.doorsOpen) {
        if (from !== inf.floor && typeof inf.lift.arriveFrom === 'function') { this._toast(this.t('walk.liftCalled'), 2400); await inf.lift.arriveFrom(from); }
        else { await this._sleep(650); await inf.lift.open(); }
      } else await this._sleep(250);
      this._shaftSet(inf, inf.floor);
      if (light) light(false);
      // step in — only when the visitor still stands at these doors (and this floor is still the loaded one)
      if (!this.disposed && this.liftInfos.includes(inf) && !this.busy && !this.riding && !this._carOf(this.player.pos) && dist(inf) < 5) {
        this.busy = true; this.glide = null;
        try { await this._walkIntoCar(inf); } finally { this.busy = false; }
      }
    } catch (e) { console.warn('[walk] lift call', e); if (light) light(false); }
    finally { this._liftCalling.delete(inf); }
  }
  async _walkIntoCar(inf) {
    const P = this.player, [cx, cz] = this._carWorld(inf);
    const from = P.pos.clone(), fy = P.yaw;
    const midYaw = fy + wrapPi(yawFromDir(cx - from.x, cz - from.z) - fy);
    const dur = Math.min(1400, Math.max(700, from.distanceTo(new THREE.Vector3(cx, from.y, cz)) * 420));
    await tween(dur, k => { P.pos.x = from.x + (cx - from.x) * k; P.pos.z = from.z + (cz - from.z) * k; P.tYaw = P.yaw = fy + (midYaw - fy) * Math.min(1, k * 2.5); P.tPitch = P.pitch = P.pitch * (1 - k); P.vel.set(0, 0, 0); });
    this.glide = null;
    await this._facePanel(inf);
  }

  // Standing spot at the back of the car, looking toward the doors with the operating panel (on the front return wall)
  // in view beside them: the whole car reads at once — walls, ceiling light, doors, floor indicator and the keys.
  _panelStand(inf) {
    const L = inf && inf.lift, sd = L && L.stand;
    if (!sd || !L.car) return null;
    L.car.updateMatrixWorld(true);
    const stand = L.car.localToWorld(new THREE.Vector3(sd.x, 0, sd.z));
    const look = new THREE.Vector3(sd.look[0] - sd.x, 0, sd.look[2] - sd.z), dist = look.length();
    look.normalize().transformDirection(L.car.matrixWorld);
    return { x: stand.x, z: stand.z, yaw: yawFromDir(look.x, look.z), pitch: Math.atan2(sd.look[1] - this.player.eye, dist) };
  }
  // Step to the back of the car and turn toward the doors / panel (portrait phones narrow the view a little).
  async _facePanel(inf, dur = 950) {
    const s = this._panelStand(inf);
    this._occupy(inf);
    if (!s) return;
    const P = this.player, fx = P.pos.x, fz = P.pos.z, fy = P.yaw, fp = P.pitch;
    const ty = fy + wrapPi(s.yaw - fy);
    this._zoomForPanel(true, dur);
    await tween(dur, k => { P.pos.x = fx + (s.x - fx) * k; P.pos.z = fz + (s.z - fz) * k; P.yaw = P.tYaw = fy + (ty - fy) * k; P.pitch = P.tPitch = fp + (s.pitch - fp) * k; P.vel.set(0, 0, 0); });
    if (!this._keyHint) { this._keyHint = true; this._toast(this.t('walk.tapKey'), 2600); }
  }
  _occupy(inf) {
    if (this._inCarInf && this._inCarInf !== inf) this._inCarInf.lift.occupied = false;
    this._inCarInf = inf || null;
    if (inf) inf.lift.occupied = true;
    if (inf) this._liftMusicOn();                             // V10-lift: soft music while inside a car
  }
  _zoomForPanel(on, dur = 700) {
    if (on) {
      if (this._zoomSaved == null) this._zoomSaved = this._zoomS;
      const a = this.camera.aspect || 1;
      const want = (0.875 * a) / this._baseTanH;             // portrait phones: ≈ 44° across → the car front fills the width, keys finger-sized
      if (want < this._zoomS) this._tweenZoom(want, dur);
    } else if (this._zoomSaved != null) {
      const to = this._zoomSaved; this._zoomSaved = null;
      this._tweenZoom(to, dur);
    }
  }
  _tweenZoom(to, dur) {
    const from = this._zoomS, tok = (this._zoomTok = (this._zoomTok || 0) + 1);
    return tween(dur, k => { if (tok !== this._zoomTok) return; this._zoomS = from + (to - from) * k; this._applyFov(); });
  }

  async _pressLiftButton(floor, act) {
    if (this.busy && !this.riding) return;
    let inf = this.riding ? this._inCarInf : this._carOf(this.player.pos);
    if (!inf) {
      inf = this._infOfAction(act) || this._nearestLift(null, true);
      if (!inf) return;
      this._liftMusicPrime();
      this.busy = true;
      try { if (!inf.lift.doorsOpen) await inf.lift.open(); await this._walkIntoCar(inf); } finally { this.busy = false; }
    }
    return this._pressKey(inf, floor);
  }
  // ======================= lift: collective control (V10-lift) =======================
  // The car the visitor rides keeps a set of calls (keys lit on the 3D keypad and on the HUD "Поверх" grid alike). A key
  // adds its floor; a lit key pressed again cancels it, unless the car is already braking for that floor. The car goes on in
  // its direction serving every call on the way (also calls added while it travels, when it can still stop for them), then
  // reverses. At each stop: chime, doors open, held LIFT_SPEC.dwell (the close key ends the hold, the open key restarts it),
  // then on to the next call. With no calls left the car waits with its doors open. The visitor stepping out of the car
  // CLEARS the remaining calls (the car stays at that floor: `_shaftAt`).
  _liftSpec() { return (this.mods && this.mods.commons && this.mods.commons.LIFT_SPEC) || { dwell: 4500, pressDwell: 3000 }; }
  _liftKey(inf) { return inf ? inf.bId + ':' + inf.doorIndex : ''; }
  _liftQueue(inf) {
    const key = this._liftKey(inf);
    if (!this._lq || this._lq.key !== key) { if (this._lq) this._lq.calls.clear(); this._lq = { key, calls: new Set(), dir: 0, dwellUntil: 0, run: null }; }
    return this._lq;
  }
  _liftNext(F, calls, dir, at) {
    const fn = this.mods && this.mods.commons && this.mods.commons.liftNextStop;
    if (fn) return fn(F, calls, dir, at);
    let best = null; for (const f of calls) if (best == null || Math.abs(F.indexOf(f) - F.indexOf(at)) < Math.abs(F.indexOf(best) - F.indexOf(at))) best = f;
    return best == null ? null : { floor: best, dir: Math.sign(F.indexOf(best) - F.indexOf(at)) };
  }
  // where a shaft's car stands (remembered per lift for the page session)
  _shaftAt(inf) {
    const k = this._liftKey(inf), m = this._shafts || (this._shafts = new Map());
    if (m.has(k)) return m.get(k);
    const F = liftFloors(inf.bId);
    return inf.doorIndex ? F[Math.floor(F.length / 2)] : (F.includes(1) ? 1 : F[0]);
  }
  _shaftSet(inf, f) { (this._shafts || (this._shafts = new Map())).set(this._liftKey(inf), f); }
  // light the keys of the car we are in exactly as the calls are; the HUD grid follows
  _liftSync() {
    const Q = this._lq, inf = this._inCarInf;
    for (const i of this.liftInfos) if (i.lift && i.lift.setCalls) i.lift.setCalls(Q && inf && this._liftKey(i) === Q.key ? Q.calls : null);
    if (this._rideLift && this._rideLift.setCalls) this._rideLift.setCalls(Q ? Q.calls : null);
    this._renderLiftPanel();
  }
  // A floor key (3D keypad or the HUD grid).
  async _pressKey(inf, floor, opts = {}) {
    if (!inf || !liftFloors(inf.bId).includes(floor)) return;   // each tower has its own keypad: −1, 1 … N
    const L = inf.lift, Q = this._liftQueue(inf), S = this._liftSpec(), now = performance.now();
    this._click();
    this._liftMusicOn();
    if (Q.calls.has(floor)) {
      const m = this.riding && this._rideLift && this._rideLift.motion;
      if (m && m.braking && m.target === floor) { if (L.press) L.press(floor); return; }   // already stopping there: stays lit
      Q.calls.delete(floor);
      if (L.press) L.press(floor);
      this._liftSync();
      if (!Q.calls.size && !this.riding) Q.dir = 0;
      return;
    }
    const stopped = !this.riding && !L.moving;
    if (stopped && floor === inf.floor) {                      // this floor: the doors (re)open
      if (L.press) L.press(floor, 500);
      Q.dwellUntil = now + S.pressDwell;
      if (!L.doorsOpen) L.open();
      return;
    }
    Q.calls.add(floor);
    if (!Q.dir) { const F = liftFloors(inf.bId); Q.dir = Math.sign(F.indexOf(floor) - F.indexOf(this.riding ? (this._liftFloorNow ?? inf.floor) : inf.floor)) || 1; }
    if (L.press) L.press(floor);
    this._liftSync();
    if (stopped) Q.dwellUntil = Math.max(Q.dwellUntil, now + (opts.quick ? 400 : S.pressDwell));
    if (!Q.run) Q.run = this._liftRun(Q).catch(e => console.warn('[walk] lift run', e)).finally(() => { Q.run = null; });
    return Q.run;
  }
  async _liftRun(Q) {
    const S = this._liftSpec();
    while (Q === this._lq && Q.calls.size && !this.disposed) {
      let inf = this._inCarInf;
      if (!inf || this._liftKey(inf) !== Q.key) break;
      // the doors stay open until the hold time is over (the close key ends it)
      while (Q === this._lq && Q.calls.size && inf.lift.doorsOpen && performance.now() < Q.dwellUntil && !this.disposed) await this._sleep(80);
      if (Q !== this._lq || !Q.calls.size || this.disposed) break;
      if (this.busy || this.riding) { await this._sleep(100); continue; }   // still stepping in / turning
      inf = this._inCarInf; if (!inf || this._liftKey(inf) !== Q.key) break;
      const F = liftFloors(inf.bId), nx = this._liftNext(F, Q.calls, Q.dir, inf.floor);
      if (!nx) break;
      if (nx.floor === inf.floor) { Q.calls.delete(nx.floor); this._liftSync(); try { await inf.lift.open(); } catch (e) { console.warn(e); } Q.dwellUntil = performance.now() + S.dwell; continue; }
      Q.dir = nx.dir;
      const reached = await this._ride(inf, nx.floor, Q);
      if (reached == null) break;
      Q.calls.delete(reached);
      const nn = this._liftNext(F, Q.calls, Q.dir, reached);
      if (!nn) Q.dir = 0;
      if (this._inCarInf && this._inCarInf.lift.showFloor) this._inCarInf.lift.showFloor(reached, nn ? nn.dir : 0);
      this._liftSync();
      Q.dwellUntil = performance.now() + S.dwell;
      if (this._liftLog) this._liftLog.push({ floor: reached, t: Math.round(performance.now()), calls: [...Q.calls] });
    }
  }
  // the visitor left the car: the remaining calls are cleared, the music fades out
  _liftLeft() {
    const Q = this._lq; this._lq = null;
    if (Q) Q.calls.clear();
    this._liftSync();
    // V18: the music started in the lift goes on along the corridors, lobbies, stair wells (and the car park on foot);
    // _audioZoneTick() stops it in a flat (the flat's radio takes over), outside the building and in a car
    this._liftMusicHud();
  }
  // ---- music (lift-audio.js, loaded at the top of this module)
  _liftMusic() {
    if (this._lm !== undefined && this._lm !== null) return this._lm;
    if (!LIFT_AUDIO) return null;                            // module still loading (or missing): silence
    try { this._lm = LIFT_AUDIO.createLiftMusic((this.opts && this.opts.liftMusic) || {}); this._lm.onChange(() => this._liftMusicHud()); }
    catch (e) { console.warn('[walk] lift music', e); this._lm = null; }
    return this._lm;
  }
  _liftMusicPrime() { const m = this._liftMusic(); if (m && !m.inside) m.prime(); }
  _liftMusicOn() { const m = this._liftMusic(); if (m && !m.inside) m.start(); this._liftMusicHud(); }
  _liftMusicOff() { if (this._lm && this._lm.inside) this._lm.stop(); this._liftMusicHud(); }
  _liftMusicToggle() { const m = this._liftMusic(); if (m) m.toggleMute(); this._liftMusicHud(); }
  _liftMusicHud() {
    const b = this.el && this.el.liftMusic; if (!b) return;
    const m = this._liftMusic(), muted = !!(m && m.muted);
    b.classList.toggle('off', muted); b.setAttribute('aria-pressed', String(!muted));
    const st = m && m.station; b.title = this.t('walk.liftMusic') + (st && !muted ? ' · ' + st.name : '');
    b.setAttribute('aria-label', this.t('walk.liftMusic'));
    if (this.root) this.root.classList.toggle('lmusic', !!(m && m.inside));
  }
  // ======================= V18: GT VILNYI =======================
  // The game starts with the visitor at the wheel of a car parked at the kerb of вул. Собранецька in front of the apart-hotel
  // «Apartel Uzhhorod» (вул. Собранецька, 150; OpenStreetMap node 11148721480, 48.6380419 N 22.2738690 E — the city data
  // gained a northern strip for it, tools/build-city.mjs). The rest is the existing drive mode: city, traffic, people, police,
  // the car radio. The tap on «GT VILNYI» was the choice of the game, so the one-time game notice is not shown.
  async _gtStart() {
    const GT = { lat: 48.6380419, lon: 22.2738690, street: /Собранецьк/ };
    await this._streamWorld();
    if (this.disposed || !this.fleet || !this.mods.cars) return false;
    this._cityStart(); await this._cityP;
    const CD = this._city(); if (!CD || this.disposed) return false;
    const [hx, hz] = llToWorld(GT.lat, GT.lon);
    let best = null;
    const consider = r => { const p = r.pts; for (let i = 0; i < p.length - 1; i++) { const a = p[i], b = p[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1;
      let t = ((hx - a[0]) * dx + (hz - a[1]) * dz) / l2; t = Math.max(0.15, Math.min(0.85, t)); const px = a[0] + dx * t, pz = a[1] + dz * t, d = Math.hypot(hx - px, hz - pz);
      if (!best || d < best.d) best = { r, d, p: [px, pz], f: [dx / Math.sqrt(l2), dz / Math.sqrt(l2)] }; } };
    for (const r of CD.roadsNear(hx, hz, 160)) if (r.car && r.name && GT.street.test(r.name.uk || '')) consider(r);
    if (!best) { const q = CD.roadAt(hx, hz, 250, { car: true }); if (q) consider(q.road); }
    if (!best) return false;
    const { r, p, f } = best;
    let nx = hx - p[0], nz = hz - p[1]; const al = nx * f[0] + nz * f[1]; nx -= f[0] * al; nz -= f[1] * al; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;   // towards the hotel
    const off = Math.max(1.2, (r.w || 7) / 2 - 1.15), x = p[0] + nx * off, z = p[1] + nz * off;
    let yaw = Math.atan2(f[0], f[1]); if (nx * -f[1] + nz * f[0] < 0) yaw += Math.PI;      // kerb on the car's right (right-hand traffic)
    const rec = this.fleet.addOne({ id: 'gt-vilnyi', kind: 'gt', colour: 'black', x, y: 0, z, yaw, src: 'gt' });
    this._registerCars();
    // the visitor first stands at the driver's door (road side), then gets in
    const lx = -Math.cos(yaw), lz = Math.sin(yaw);                                              // the car's left
    this._place(new THREE.Vector3(x + lx * 1.6, 0, z + lz * 1.6), yaw + Math.PI);
    this._syncCamera(); this.fleet.update(this.camera, true);
    this._gtInfo = { hotel: [+hx.toFixed(1), +hz.toFixed(1)], car: [+x.toFixed(1), +z.toFixed(1)], yaw: +yaw.toFixed(3), street: r.name ? r.name.uk : '', dist: +Math.hypot(hx - x, hz - z).toFixed(1) };
    this._gNoticeSeen = true;
    this._radioStart(); this._carAudio(); if (this._gameAudioResume) this._gameAudioResume();   // the page unlocked an <audio> in the GT tap (radio.js pool)
    for (let i = 0; i < 40 && this.busy; i++) await this._sleep(50);
    await this._enterCar(rec, { gesture: false });
    if (!this.drive) return false;
    // v0.16.1: the drive world's shaders, in the variants of the gfx frame, are compiled in slices while the page veil is still
    // up (the loading bar keeps moving); the first picture after the veil is the final one and does not stall
    { const t0 = performance.now(); let ok = false;
      try { ok = await this._gfxReadyWarm(this._isTouch ? 45000 : 30000); } catch (e) { console.warn('[walk] GT warm-up', e); }
      if (!ok && !this._gfx && !this.disposed) { try { await warmList(this.renderer, this.scene, this.camera, warmCollect(this.scene), { slice: 25, cancelled: () => this.disposed }); } catch { /* */ } }
      // the first gfx frames (still behind the veil) build what only they use: the sun's shadow-depth programs and the ~20 small
      // post-processing passes, then the mirror in its HDR variant
      this._gtBoot = false;
      for (let i = 0; i < 3 && !this.disposed; i++) await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      this._gtWarmMs = Math.round(performance.now() - t0); mark('gt-warm'); }
    if (!this.drive || this.disposed) return false;
    this._toast(this.t('walk.gt.start'), 6000);
    return true;
  }
  // ======================= V18: who plays (lift music · the flat's radio / TV · the car radio) =======================
  // zone: 'car' | 'lift' | 'apt' | 'outside' | 'commons' (corridors, lobbies, stair wells, the car park on foot)
  _audioZone() {
    if (this.drive) return 'car';
    if (this._inCarInf || this.riding) return 'lift';
    const P = this.player.pos;
    if (this.loaded.size && this._aptAt(P)) return 'apt';
    if (this.mode === '360' && this.apt && !this.commons) return 'apt';
    if (this._isOutside && this._isOutside(P) && P.y > -0.75) return 'outside';
    return 'commons';
  }
  _audioZoneTick() {
    if (this.disposed || this.busy && this._zone) return;
    const now = performance.now(); if (now - (this._zoneT || 0) < 180) return; this._zoneT = now;
    const z = this._audioZone(), prev = this._zone;
    const e = z === 'apt' ? (this._aptAt(this.player.pos) || (this.unit && this.loaded.get(this.unit.id)) || null) : null, aid = e ? e.unit.id : null;
    if (z === prev && aid === this._zoneApt) return;
    this._zone = z; this._zoneApt = aid;
    // lift music: plays in the lift and on along the common areas; a flat, the street or a car end it
    if (z !== 'lift' && z !== 'commons') this._liftMusicOff();
    if (z === 'apt') {
      this._homeMedia().then(H => { if (H && this._zone === 'apt' && e && this._zoneApt === e.unit.id) H.enter({ unitId: e.unit.id, tvs: (e.apt && e.apt.tvs) || [] }); });
    } else if (this._home) this._home.leave();
    this._emitAudio && this._emitAudio(z, prev);
  }
  _homeMedia() {
    if (this._homeP) return this._homeP;
    this._homeP = import('./home-media.js').then(M => {
      if (this.disposed || !this.el) return null;
      const self = this, from = new THREE.Vector3(), dir = new THREE.Vector3();
      this._home = M.createHomeMedia({
        THREE, root: this.root, hud: this.el.hud, camera: this.camera, canvas: this.canvas, t: (k, f) => this.t(k, f), toast: (m, ms) => this._toast(m, ms),
        // something solid between the eye and a point of the TV screen (the walkthrough's colliders: walls, furniture)
        blocked(a, b) { from.copy(a); dir.copy(b).sub(a); const L = dir.length(); if (L < 0.05) return false; dir.divideScalar(L); const mid = a.clone().addScaledVector(dir, L / 2);
          return self._cast(self._near(self.solids, mid, L / 2 + 0.3), from, dir, L - 0.06).length > 0; },
      });
      return this._home;
    }).catch(e => { console.warn('[walk] home-media.js unavailable', e); this._home = null; return null; });
    return this._homeP;
  }
  async _liftDoorKey(act) {
    const inf = (this.riding && this._inCarInf) || this._carOf(this.player.pos) || this._infOfAction(act);
    if (!inf) return;
    const L = inf.lift;
    this._click();
    if (L.press) L.press(act.open ? 'open' : 'close', 700);
    if (this.riding || L.moving) return;                       // travelling: the door keys do nothing
    const Q = this._lq && this._lq.key === this._liftKey(inf) ? this._lq : null;
    try {
      if (act.open) { if (Q) Q.dwellUntil = performance.now() + this._liftSpec().dwell; await L.open(); }
      else { if (Q) Q.dwellUntil = 0; if (!Q || !Q.calls.size) await L.close(); }   // with calls the car departs at once (it closes them)
    } catch (e) { console.warn(e); }
  }
  _liftAlarm(act) {
    const inf = (this.riding && this._inCarInf) || this._carOf(this.player.pos) || this._infOfAction(act);
    this._click(); this._bell();
    if (inf && inf.lift.press) inf.lift.press('bell', 1600);
    this._toast(this.t('walk.alarm'), 2200);
  }

  // One leg of a ride: from inf.floor to `target` (Q = the collective call set: the car may stop earlier for a call on
  // the way, or later when its target is cancelled). → the floor reached (null when no ride happened).
  async _ride(inf, target, Q = null) {
    if (this.riding || !this.unit) return null;
    const from = inf.floor;
    if (target === from) { if (!inf.lift.doorsOpen) inf.lift.open(); return from; }
    this.riding = true; this.glide = null; this.root.classList.add('riding');
    this._rideTarget = target; this._rideLift = inf.lift; this._renderLiftPanel();
    const P = this.player, bId = inf.bId;
    this._occupy(inf);
    // stand at the panel (the floor screen counts the floors while we travel)
    const st = this._panelStand(inf);
    if (st) {
      const sx = P.pos.x, sz = P.pos.z, sy = P.yaw, sp = P.pitch, ty = sy + wrapPi(st.yaw - sy);
      const far = Math.hypot(st.x - sx, st.z - sz) > 0.05 || Math.abs(ty - sy) > 0.05;
      if (far) { this._zoomForPanel(true, 500); await tween(500, k => { P.pos.x = sx + (st.x - sx) * k; P.pos.z = sz + (st.z - sz) * k; P.yaw = P.tYaw = sy + (ty - sy) * k; P.pitch = P.tPitch = sp + (st.pitch - sp) * k; }); }
    } else {
      const [cx, cz] = this._carWorld(inf), sx = P.pos.x, sz = P.pos.z;
      await tween(350, k => { P.pos.x = sx + (cx - sx) * k; P.pos.z = sz + (cz - sz) * k; });
    }
    // Camera rides a proxy parented like the car: anchor.y follows onTick.
    const anchor = new THREE.Object3D(); anchor.name = 'walk-lift-anchor';
    anchor.position.set(P.pos.x, floorY(bId, from), P.pos.z);
    this.scene.add(anchor); anchor.add(this.camera);
    this.camera.position.set(0, P.eye, 0);
    this._anchor = anchor;
    // Build the destination floor while we travel (its own car is hidden until we arrive); a new stop on the way
    // (collective control) starts the build of that floor and drops the other one.
    const hideTwin = c => { const tw = c && (c._infos || []).find(i => i.bId === inf.bId && i.core === inf.core && i.doorIndex === inf.doorIndex); if (tw && tw.lift.group) tw.lift.group.visible = false; return c; };
    let nextF = target, nextP = this._buildCommons(bId, target).then(hideTwin);
    const onRetarget = f => {
      if (f === nextF || this.disposed) return;
      nextP.then(c => { if (c && c !== this.commons) this._disposeCommons(c); }).catch(() => {});
      nextF = f; nextP = this._buildCommons(bId, f).then(hideTwin);
      this._rideTarget = f; this._renderLiftPanel();
    };
    let absMode = null, lastY = null, lastT = 0, vy = 0;
    this._rideSway = 0; this._rideSpeed = 0;
    const y0 = floorY(bId, from), FL = liftFloors(bId), yLo = floorY(bId, FL[0]), yHi = floorY(bId, FL[FL.length - 1]);
    let y1 = floorY(bId, target), reached = target;
    const onTick = y => {
      if (typeof y !== 'number' || !isFinite(y)) return;
      if (absMode === null && Math.abs(y0) > 0.3) absMode = Math.abs(y - y0) < Math.abs(y);
      const wy = absMode === false ? y0 + y : y;
      anchor.position.y = Math.min(Math.max(wy, yLo - 0.5), yHi + 0.5);
      this._liftFloorNow = this._floorFromY(anchor.position.y, bId);
      // acceleration feel: the eye lags behind the car (dips when accelerating up, lifts when braking)
      const now = performance.now();
      if (lastY != null && now > lastT) {
        const dt = Math.max(0.008, (now - lastT) / 1000), v = (anchor.position.y - lastY) / dt, acc = (v - vy) / dt;
        vy += (v - vy) * 0.5;
        const want = Math.max(-0.035, Math.min(0.035, -acc * 0.012));
        this._rideSway += (want - this._rideSway) * 0.18;
        this._rideSpeed = Math.abs(vy);
      }
      lastY = anchor.position.y; lastT = now;
    };
    let next;
    try {
      await nextP;
      if (typeof inf.lift.travelTo === 'function') {
        const r = await inf.lift.travelTo(target, onTick, { calls: Q ? Q.calls : null, onRetarget, noOpen: true });
        if (typeof r === 'number') reached = r;
      } else { const F = liftFloors(bId); await tween(Math.min(6000, Math.max(1800, 1200 * Math.abs(F.indexOf(target) - F.indexOf(from)))), k => onTick(y0 + (y1 - y0) * k)); }
      next = await nextP;
      if (next && next.floor !== reached) { this._disposeCommons(next); next = await this._buildCommons(bId, reached).then(hideTwin); }
    } catch (e) { console.warn('[walk] lift travel', e); if (!next) next = await nextP.catch(() => null); }
    y1 = floorY(bId, reached);
    if (this.disposed) return null;
    this._rideSway = 0; this._rideSpeed = 0;
    // Arrive: swap commons, drop the camera back into the world at the same spot of the twin car.
    anchor.remove(this.camera); this.scene.add(this.camera); this.scene.remove(anchor); this._anchor = null;
    P.pos.y = this._targetY = y1;
    let arrived = null;
    if (next) {
      const [lx0, lz0] = worldToLocal(bId, P.pos.x, P.pos.z), offX = lx0 - inf.car[0], offZ = lz0 - inf.car[1];
      this._disposeCommons();
      this._activateCommons(next);
      this.floor = reached; this.bId = bId;
      const twin = this.liftInfos.find(i => i.bId === inf.bId && i.core === inf.core && i.doorIndex === inf.doorIndex);
      if (twin) {
        arrived = twin;
        if (twin.lift.group) twin.lift.group.visible = true;
        // same car-relative spot (a shaft may sit a few centimetres differently on another floor plate)
        const [tx, tz] = localToWorldXZ(bId, twin.car[0] + offX, twin.car[1] + offZ); P.pos.x = tx; P.pos.z = tz;
        twin.lift.car.visible = true;
        this._occupy(twin);
        this._shaftSet(twin, reached);
        this._rideLift = null; this._liftSync();
        this._syncCamera();
        try { if (!twin.lift.doorsOpen) await twin.lift.open(); } catch (e) { console.warn(e); }
      }
    } else { try { await inf.lift.open(); } catch (e) { console.warn(e); } }
    this._syncCamera();
    this._hideFloorsForWalker(true);
    this.riding = false; this._rideTarget = null; this._liftFloorNow = null; this._rideLift = null;
    this.root.classList.remove('riding');
    this._renderLiftPanel(); this._updateHud(true);
    // last stop: turn back toward the open doors, ready to walk out (with more calls the visitor stays at the keypad)
    const more = Q && [...Q.calls].some(f => f !== reached);
    if (arrived && !more) {
      const [nx, nz] = dirToWorld(arrived.bId, arrived.n[0], arrived.n[1]);
      const [cx, cz] = this._carWorld(arrived);
      const sx = P.pos.x, sz = P.pos.z, sy = P.yaw, sp = P.pitch, ty = sy + wrapPi(yawFromDir(nx, nz) - sy);
      this._zoomForPanel(false, 800);
      this.busy = true;
      try { await tween(800, k => { P.pos.x = sx + (cx - sx) * k; P.pos.z = sz + (cz - sz) * k; P.yaw = P.tYaw = sy + (ty - sy) * k; P.pitch = P.tPitch = sp * (1 - k); }); }
      finally { this.busy = false; }
    }
    return reached;
  }
  // The stop nearest to a height in a tower's shaft (−1, 1 … N) — what the floor indicator shows during a ride.
  // (data.js floorFromY gives the storey band containing y; a car between two stops reads better with the nearest one.)
  _floorFromY(y, bId = this.bId) {
    const F = liftFloors(bId); if (!F.length) return floorFromY(bId, y);
    let best = F[0], bd = Infinity; for (const f of F) { const d = Math.abs(floorY(bId, f) - y); if (d < bd) { bd = d; best = f; } } return best;
  }

  // ======================= glide =======================
  // Glide target; a closed apartment door on the way shortens it to a comfortable spot ~0.7 m in front of the leaf.
  _glideTo(x, z, direct = false) {
    if (!direct && (this._glideNav(x, z) || this._glideViaBalconyDoor(x, z))) return;
    const P = this.player.pos, dx = x - P.x, dz = z - P.z, L = Math.hypot(dx, dz);
    let door = false;
    if (L > 0.3) {
      const dir = new THREE.Vector3(dx / L, 0, dz / L), o = new THREE.Vector3(P.x, P.y + 1.0, P.z);
      const hit = this._cast(this._solidsNear(P, L + 1), o, dir, L + 0.35)[0];
      for (let n = hit && hit.object; n; n = n.parent) { const ud = n.userData || {}; if (ud.doorLeaf || (ud.action && ud.action.type === 'aptDoor')) { door = !ud._open && !ud._anim && !(ud.action && ud.action.part === 'balconyDoor'); break; } }
      if (door) {
        const d = Math.max(0, hit.distance - 0.7);
        if (d < 0.15) { this.glide = null; this._doorHint(true); return; }
        x = P.x + dir.x * d; z = P.z + dir.z * d;
      }
    }
    this.glide = { x, z, t: 0, stuck: 0, door };
  }
  _glideTap(clientX, clientY) {
    if (this.mode === '360' || this.riding) return;
    const hit = this._pickAt(clientX, clientY, true);
    const act = hit && this._actionOf(hit);
    if (act) {
      // double-tap on a balcony door (or on the curtain drawn across it): walk out / in through it
      const bd = this._balconyDoorOf(act, hit);
      if (bd) this._glideThroughDoor(bd.e, bd.d, hit.point);
      return;
    }
    const P = this.player;
    if (hit && hit.object.userData.floor && hit.distance < 35 && Math.abs(hit.point.y - P.pos.y) < 1.5) return this._glideTo(hit.point.x, hit.point.z);
    if (hit && !hit.object.userData.floor && hit.distance < 35) { // clicked a wall/furniture → go to its foot
      const d = new THREE.Vector3(hit.point.x - P.pos.x, 0, hit.point.z - P.pos.z); const L = d.length();
      if (L > 0.6) { d.multiplyScalar((L - 0.5) / L); return this._glideTo(P.pos.x + d.x, P.pos.z + d.z); }
    }
    this._glideTo(P.pos.x - Math.sin(P.yaw) * 2.5, P.pos.z - Math.cos(P.yaw) * 2.5);
  }

  // ======================= concierge (ground-floor reception, commons.concierges) =======================
  // She follows the visitor with her head inside 6 m, waves/nods at ~4.5 m and offers help at ~3 m (or on tap).
  _conciergeTick(dt) {
    const list = this.commons && this.commons.concierges;
    if (!list || !list.length) { if (this._cgOpen) this._cgClose(); return; }
    const eye = this.camera.getWorldPosition(this._cgEye || (this._cgEye = new THREE.Vector3()));
    const away = this.riding || this.drive || this.mode === '360';
    for (const cg of list) {
      let d;
      try { d = cg.update(dt, away ? null : eye); } catch (e) { if (!this._cgErr) { this._cgErr = true; console.warn('[walk] concierge', e); } continue; }
      if (away || this.busy) continue;
      if (d < 4.5 && !cg._greeted) { cg._greeted = true; cg.greet(); }
      else if (d > 6.5) cg._greeted = false;
      if (d < 3 && !cg._near) { cg._near = true; if (!this._cgOpen) this._cgShow(cg, { auto: true }); }
      else if (d > 4.2 && cg._near) { cg._near = false; if (this._cgOpen && this._cgCur === cg) this._cgClose(); }
    }
  }
  _cgShow(cg, { auto = false, stair = null } = {}) {
    if (!this.el) return;
    if (this._icOpen) this._icClose();
    this._cgStair = stair ?? cg.stair;   // the lifts she sends you to (called from an entrance intercom: that staircase)
    if (!this.el.cg) {
      const d = document.createElement('div'); d.className = 'vw-cg vw-panel'; d.setAttribute('role', 'dialog');
      d.innerHTML = `<div class="hd"><span class="av" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#e6c987" stroke-width="1.3" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M15.2 5.6c1.3.2 2.2 1.2 2 2.4"/><path d="M5 20c.6-4 3.4-6.2 7-6.2s6.4 2.2 7 6.2"/><path d="M10 14.2 12 17l2-2.8"/></svg></span>
        <div class="who"><b></b><span></span></div><button class="ib vo" data-cg="voice" aria-pressed="false"></button><button class="ib" data-cg="close">✕</button></div>
        <p class="msg" aria-live="polite"></p><div class="acts"></div>`;
      this.el.hud.appendChild(d); this.el.cg = d;
      this._cgVoice = lsGet('vrc.walk.voice') === '1';
    }
    this._cgCur = cg; this._cgAuto = auto; this._cgOpen = true;
    this._cgRender('main');
    this.el.cg.classList.add('show');
    if (!auto) cg.greet();
    const ua = typeof navigator !== 'undefined' && navigator.userActivation;
    if (this._cgVoice && (!auto || !ua || ua.hasBeenActive)) this._cgSpeak(this.t('walk.cg.hello'));
  }
  _cgClose() {
    this._cgOpen = false;
    if (this.el && this.el.cg) this.el.cg.classList.remove('show');
    try { if (this._cgSpoke && typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* optional */ }
  }
  _cgRender(view = 'main') {
    const d = this.el && this.el.cg; if (!d) return;
    this._cgView = view;
    const t = k => this.t('walk.cg.' + k), esc = x => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    d.dir = this.dir; d.lang = this.lang;
    d.setAttribute('aria-label', t('role'));
    d.querySelector('.who b').textContent = t('name');
    d.querySelector('.who span').textContent = t('role');
    const vo = d.querySelector('.vo');
    vo.innerHTML = this._cgVoice
      ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>'
      : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';
    vo.classList.toggle('on', !!this._cgVoice); vo.setAttribute('aria-pressed', String(!!this._cgVoice));
    vo.title = t('voice'); vo.setAttribute('aria-label', t('voice'));
    const x = d.querySelector('[data-cg=close]'); x.title = t('close'); x.setAttribute('aria-label', t('close'));
    const msg = d.querySelector('.msg'), acts = d.querySelector('.acts');
    const u = this.unit;
    if (view === 'floors') {
      msg.textContent = t('pickFloor');
      acts.className = 'acts fl';
      const fl = liftFloors(this.bId), mine = u && u.building === this.bId ? u.floor : null;
      acts.style.gridTemplateColumns = fl.length > 12 ? 'repeat(6,1fr)' : '';
      acts.innerHTML = fl.map(f => `<button data-cg="f" data-f="${f}" class="${f === this.floor ? 'here' : ''}${f === mine ? ' mine' : ''}"${f === this.floor ? ' aria-current="true"' : ''}>${esc(floorLabel(f))}</button>`).join('')
        + `<button class="wide" data-cg="back">${esc(t('back'))}</button>`;
      return;
    }
    msg.textContent = t('hello');
    acts.className = 'acts'; acts.style.gridTemplateColumns = '';
    const fName = u ? this._floorName(u.floor) : '';
    acts.innerHTML = `
      <button class="pri" data-cg="apt"><i>⌂</i><span>${esc(t('myApt'))}${u ? `<small>${esc(fName)} · ${esc(u.apNo ?? '')}</small>` : ''}</span></button>
      <button data-cg="floors"><i>⇅</i><span>${esc(t('floors'))}</span></button>
      <button data-cg="park"><i>P</i><span>${esc(t('parking'))}</span></button>
      <button data-cg="model"><i>◇</i><span>${esc(t('model'))}</span></button>
      <button data-cg="book" style="grid-column:1/-1"><i>✦</i><span>${esc(t('book'))}</span></button>
      <button class="wide" data-cg="close">${esc(t('close'))}</button>`;
  }
  async _cgAction(k, b) {
    this._click && this._click(0.3);
    if (k === 'close') return this._cgClose();
    if (k === 'back') return this._cgRender('main');
    if (k === 'floors') return this._cgRender('floors');
    if (k === 'voice') {
      this._cgVoice = !this._cgVoice; lsSet('vrc.walk.voice', this._cgVoice ? '1' : '0');
      this._cgRender(this._cgView);
      if (this._cgVoice) this._cgSpeak(this.el.cg.querySelector('.msg').textContent);
      else try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* optional */ }
      return;
    }
    if (k === 'f') { const f = +b.dataset.f; if (f === this.floor || !liftFloors(this.bId).includes(f)) return; this._cgClose(); return this._cgRide(f); }
    this._cgClose();
    if (k === 'apt') return this._cgGoApt();
    if (k === 'park') return this._cgRide(-1);
    if (k === 'model') return this._goto('apartment');
    if (k === 'book') return this._cgBook();
  }
  // Take the lift by the reception to another floor: call it, step in, press the key, ride.
  async _cgRide(floor) {
    if (this.riding || this.busy || !this.unit) return false;
    if (floor === this.floor) return true;
    this._toast(this.t('walk.cg.going'), 2200);
    const stair = this._cgStair ?? (this._cgCur ? this._cgCur.stair : null);
    if (stair != null && this._isOutside()) await this._walkIn(this.bId, stair);   // called from the entrance intercom
    await this._callLift(stair, this.bId);
    const inf = this._carOf(this.player.pos);
    if (!inf) return false;
    await this._pressKey(inf, floor, { quick: true });
    return this.floor === floor;
  }
  async _cgGoApt() {
    const u = this.unit; if (!u) return;
    // the lobby's lifts serve this tower only: a flat in another tower is reached by the jump itself
    if (u.building === this.bId && u.floor !== this.floor && !(await this._cgRide(u.floor))) return;
    await this._goto('corridor');   // the walk from the lift to the door, then stand before it
  }
  _cgBook() {
    const id = this.unit && this.unit.id, V = typeof window !== 'undefined' ? window.VRC : null;
    if (V && typeof V.openBooking === 'function') { try { V.openBooking(id); return; } catch (e) { console.warn('[walk] openBooking', e); } }
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'vrc:navigate', hash: '#contact', unitId: id }, '*');
        try { window.parent.location.hash = 'contact'; } catch { /* cross-origin parent: the message does it */ }
        return;
      }
    } catch { /* no parent access */ }
    this.opts.onExit && this.opts.onExit();
    setTimeout(() => {
      const el = document.getElementById('contact') || document.querySelector('.foot-contact');
      try { if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); else location.hash = 'contact'; } catch { /* optional */ }
    }, 60);
  }
  _cgSpeak(text) {
    if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined' || !text) return;
    try {
      const l2 = String(this.lang).slice(0, 2).toLowerCase();
      const LC = { he: 'he-IL', en: 'en-GB', ro: 'ro-RO', uk: 'uk-UA', fr: 'fr-FR', it: 'it-IT', de: 'de-DE' };
      speechSynthesis.cancel();
      const ut = new SpeechSynthesisUtterance(text);
      ut.lang = LC[l2] || 'en-GB'; ut.rate = 0.97; ut.pitch = 1.05;
      const vs = (speechSynthesis.getVoices && speechSynthesis.getVoices()) || [];
      const cand = vs.filter(v => String(v.lang || '').toLowerCase().replace('_', '-').startsWith(l2));
      const v = cand.find(v => /female|woman|samantha|victoria|karen|moira|tessa|serena|carmit|zira|hedda|katja|anna|alice|amelie|aurelie|milena|ioana|lesya|paulina/i.test(v.name)) || cand[0];
      if (v) ut.voice = v;
      speechSynthesis.speak(ut); this._cgSpoke = true;
    } catch (e) { console.warn('[walk] speech', e); }
  }
  // The walker crossed into an apartment (past its entrance door line): tell the page and draw the curtains open.
  _aptEnterWatch() {
    if (this.riding || !this.loaded.size) return;
    const e = this._aptAt(this.player.pos), id = e ? e.unit.id : null;
    if (id === this._inAptId) return;
    this._inAptId = id;
    if (!e) return;
    try { if (e.apt && typeof e.apt.openCurtains === 'function') e.apt.openCurtains(); } catch (err) { console.warn('[walk] openCurtains', err); }
    try { window.dispatchEvent(new CustomEvent('vrc:apt-enter', { detail: { unitId: id } })); } catch (err) { console.warn('[walk] vrc:apt-enter', err); }
  }

  // ======================= frame loop =======================
  _loop() {
    if (this.disposed) return;
    this._raf = requestAnimationFrame(this._loop);
    if (this._paused || this._pano || this._photoPaused) return;   // hidden tab, or a photoreal tour owns the screen
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this._ghosts && this._ghosts.length) this._reconcileGhosts();
    this._update(dt);
    if (this.apt && this.apt.game) this.apt.game.frame(this, dt);   // snooker table (snooker.js): "Play" prompt; in play mode it owns the camera (walking is held by this.busy)
    try { this.env && this.env.update && this.env.update(dt, this.camera); } catch (e) { if (!this._envErr) { console.warn(e); this._envErr = true; } }
    if (this._game) this._gameTick(dt);                              // V9: people + police, after the cars moved (drive-game.js)
    if (this._gtBoot) return;                                        // v0.16.1: GT start — nothing is drawn behind the page veil
    this._warmTick();                                                // v0.16.1: new streamed meshes compile in slices (js/three/warm.js)
    if (this._renderFrame) this._renderFrame(dt); else this.renderer.render(this.scene, this.camera);   // V28: the drive world goes through gfx.js (plain render elsewhere)
    if (this._dyn) this._dyn.frame(performance.now());
  }

  // v0.16.1: in the city (driving, or on foot outdoors) a mesh that appears with a material never compiled before is hidden for
  // a few frames while its program links in a slice of its own, in the variant of the frame that will draw it
  _warmTick() {
    if (!this._warmer) {
      if (!this._worldReady) return;
      this._warmer = createWatcher(this.renderer, this.scene, () => this.camera, {
        state: () => (this.drive && this._gfx && this._gfxSun && this._gfx.driveState ? this._gfx.driveState(this.env && this.env.sun) : null),
        prep: o => { if (this.drive && this._gfxSun && this._gfxCastOne) this._gfxCastOne(o); },
        enabled: () => !!this.drive || !!(this._isOutside && this._isOutside(this.player.pos)),
        slice: this._isTouch ? 10 : 14 });
      this._warmer.adopt();                                          // what is there now was compiled by the start
    }
    this._warmer.tick(performance.now());
  }

  _update(dt) {
    const P = this.player;
    if (this.drive) {
      if (!this.busy) this._driveUpdate(dt);
      this._autoDoors(dt); this._outdoorWatch(); this._cullWorld(); this._audioZoneTick();
      if (this._expT) { const r = this.renderer; r.toneMappingExposure += (this._expT - r.toneMappingExposure) * damp(2.5, dt); }
      const now = performance.now();
      if (now - this._lastHud > 200) { this._lastHud = now; this._updateHud(); }
      if (now - this._lastMap > 110) { this._lastMap = now; this._drawMap(); }
      return;
    }
    // look
    let turn = 0;
    if (this.keys.has('ArrowLeft') || this.pad.l) turn += 1;
    if (this.keys.has('ArrowRight') || this.pad.r) turn -= 1;
    if (turn) { P.tYaw += turn * 1.5 * dt; this.touched360 = true; }
    if (this.mode === '360' && !this.touched360 && !this._dragging) P.tYaw += 0.09 * dt;
    P.yaw += (P.tYaw - P.yaw) * damp(14, dt);
    P.pitch += (P.tPitch - P.pitch) * damp(14, dt);

    if (!this.riding && !this.busy && this.mode === 'walk' && this.apt) {
      let f = 0, s = 0;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.pad.u) f += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.pad.d) f -= 1;
      if (this.keys.has('KeyD')) s += 1;
      if (this.keys.has('KeyA')) s -= 1;
      const fx = -Math.sin(P.yaw), fz = -Math.cos(P.yaw), rx = Math.cos(P.yaw), rz = -Math.sin(P.yaw);
      const want = new THREE.Vector3();
      if (f || s) {
        this.glide = null;
        const sp = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) ? RUN : SPEED;
        want.set(fx * f + rx * s, 0, fz * f + rz * s).normalize().multiplyScalar(sp);
      } else if (this.glide) {
        const g = this.glide, dx = g.x - P.pos.x, dz = g.z - P.pos.z, L = Math.hypot(dx, dz);
        g.t += dt;
        if ((L < 0.12 || (g.next && g.next.length && L < (g.nav ? 0.16 : 0.3))) && g.next && g.next.length) { const n = g.next.shift(); g.x = n[0]; g.z = n[1]; g.stuck = 0; }
        else if (L < 0.12 || g.t > (g.nav ? 30 : 12)) { this.glide = null; if (g.door) this._doorHint(true); }
        else want.set(dx / L, 0, dz / L).multiplyScalar(Math.min(1.9, (g.next && g.next.length ? 1.2 : 0) + L * 1.8 + 0.25) * Math.min(1, 0.35 + g.t * 2.2));
      }
      P.vel.lerp(want, damp(want.lengthSq() ? 7 : 10, dt));
      if (P.vel.lengthSq() > 1e-6) {
        const d = P.vel.clone().multiplyScalar(dt), exp = d.length();
        const got = this._move(d);
        if (this.glide) { if (got < exp * 0.3) { this.glide.stuck += dt; if (this.glide.stuck > 0.35) { this.glide = null; this._doorHint(); } } else this.glide.stuck = 0; }
        else if (f > 0 && got < exp * 0.2) this._doorHint();
        if (got < exp * 0.2 && !f && !s) P.vel.multiplyScalar(0.5);
      }
      // stairs / steps: follow the floor under us
      if (this._targetY != null) {
        const fy = this._floorAt(P.pos.x, P.pos.y, P.pos.z, this._near(this.floors, P.pos, 1.2));
        if (fy !== null) this._targetY = fy;
        P.pos.y += (this._targetY - P.pos.y) * damp(12, dt);
      }
      this._autoDoor(f > 0);
      this._carWatch();
      this._carChipWatch();
      this._sofaWatch();
      this._outdoorWatch();
    }
    this._autoDoors(dt);
    this._balconyDoorsTick(dt);
    this._syncCamera();
    this._conciergeTick(dt);
    this._roomsTick();
    this._intercomTick();
    this._aptEnterWatch();
    this._audioZoneTick();                                         // V18: lift music → flat radio / TV hand-over
    if (this._home && this._home.inside) this._home.frame();       // V18: the Kvartal 95 picture laid over the TV in view
    this._cullWorld();
    if (this.fleet) { this.fleet.update(this.camera); this._carsTick(dt); }   // V6-cars: shoved cars, alarms, smoke (drive.js)
    if (this._expT) { const r = this.renderer; r.toneMappingExposure += (this._expT - r.toneMappingExposure) * damp(2.5, dt); }

    const now = performance.now();
    if (now - this._lastHud > 200) { this._lastHud = now; this._updateHud(); }
    if (now - this._lastMap > 110) { this._lastMap = now; this._drawMap(); }
    this._updateDim(now);
  }

  _syncCamera() {
    const P = this.player, cam = this.camera;
    if (this._anchor) cam.position.set(P.pos.x - this._anchor.position.x, P.eye, P.pos.z - this._anchor.position.z);
    else cam.position.set(P.pos.x, P.pos.y + P.eye, P.pos.z);
    if (this._anchor) {   // riding: eye lag from the car's acceleration + a whisper of sway at speed
      const t = performance.now() / 1000, sp = Math.min(1, (this._rideSpeed || 0) / 2.5);
      cam.position.y += this._rideSway || 0;
      cam.rotation.set(P.pitch + Math.sin(t * 1.7) * 0.0025 * sp, P.yaw, Math.sin(t * 2.3) * 0.004 * sp, 'YXZ');
    } else cam.rotation.set(P.pitch, P.yaw, 0, 'YXZ');
    this._syncEnvMap();
  }
  // Interior IBL indoors, sky IBL outdoors (balcony, street) for correct glass/metal reflections.
  _syncEnvMap() {
    const cur = this.scene.environment;
    if (cur && !this._isRoomEnv(cur)) this.skyEnv = cur;
    const outside = this._placeKind === 'outdoor';
    const want = (!outside && this.roomEnv) ? this.roomEnv : this.skyEnv;
    if (want && cur !== want) this.scene.environment = want;
  }

  // Loaded apartments' doors open by themselves when you WALK into them (pad/keys); a glide stops at a closed door.
  _autoDoor(walking) {
    if (!walking || !this.loaded.size) return;
    const P = this.player.pos;
    if (this.player.vel.lengthSq() < 0.05) return;
    for (const e of this.loaded.values()) {
      const leaf = e.apt.doorLeaf;
      if (!leaf || leaf.userData._open || leaf.userData._anim || leaf.userData._autoDone) continue;
      const [x, z] = unitToWorld(e.unit, (e.apt.entrance && e.apt.entrance.u) ?? e.unit.door.u, 0);
      if (Math.abs(P.y - floorY(e.unit.building, e.unit.floor)) > 1 || Math.hypot(P.x - x, P.z - z) > 1.5) continue;
      leaf.userData._autoDone = true; this._toggleDoor(leaf, true);
    }
  }
  // ---- balcony / loggia / terrace doors (apt.balconyDoors): open on approach from either side, close behind you ----
  // Per-door walker state: auto = opened by proximity (so it may close again by itself; a door opened by a tap or by
  // starting on the balcony stays open until tapped), far = seconds spent away, hold = the user just tapped it shut →
  // no auto-opening until they step back (otherwise it would re-open in their face).
  _bdS(d) {
    const m = this._bdState || (this._bdState = new WeakMap());
    let s = m.get(d); if (!s) m.set(d, s = { auto: false, far: 0, hold: false });
    return s;
  }
  // Curtains drawn across a door open with it (level + room match; else the curtain whose centre is nearest in u).
  _bdCurtains(e, d, instant = false) {
    for (const c of this._bdCur(e, d)) if (!c.open && typeof c.toggle === 'function') { try { c.toggle(true, { instant }); } catch (err) { console.warn('[walk] curtain', err); } }
  }
  _bdCur(e, d) {
    const s = this._bdS(d);
    if (!s.cur) {
      const cs = (e.apt.curtains || []).filter(c => c.level === d.level && Math.abs((c.v ?? d.v) - d.v) < 0.9);
      s.cur = cs.filter(c => c.roomName === d.roomName);
      if (!s.cur.length && cs.length) s.cur = [cs.reduce((a, c) => Math.abs(c.u - d.u) < Math.abs(a.u - d.u) ? c : a)];
    }
    return s.cur;
  }
  // Walker position (or any world point) in an apartment's unit-local frame: x = u, y above its floor, z = v.
  _bdLocal(e, pos, out) { return e.apt.group.worldToLocal((out || new THREE.Vector3()).copy(pos)); }
  _bdDist(d, lp) {
    if (Math.abs(lp.y - (d.y || 0)) > 1.3) return Infinity;
    const g = doorG(d), rx = lp.x - g.p[0], rz = lp.z - g.p[1], sa = Math.max(-g.hw, Math.min(g.hw, rx * g.dir[0] + rz * g.dir[1]));
    return Math.hypot(rx - sa * g.dir[0], rz - sa * g.dir[1]);
  }
  // unit vector from the walker to the nearest point of the door's opening (unit-local x / z), or null when on it
  _bdToward(d, lp) {
    const g = doorG(d), rx = lp.x - g.p[0], rz = lp.z - g.p[1], sa = Math.max(-g.hw, Math.min(g.hw, rx * g.dir[0] + rz * g.dir[1]));
    const dx = g.p[0] + sa * g.dir[0] - lp.x, dz = g.p[1] + sa * g.dir[1] - lp.z, L = Math.hypot(dx, dz);
    return L > 1e-4 ? [dx / L, dz / L] : null;
  }
  _bdOpen(e, d, auto, instant = false) {
    const s = this._bdS(d);
    if (!d.open) { try { d.toggle(true, { instant }); } catch (err) { console.warn('[walk] balcony door', err); return; } s.auto = auto; }
    else if (!auto) s.auto = false;
    s.far = 0; s.hold = false;
    this._bdCurtains(e, d, instant);
  }
  _balconyDoorsTick(dt) {
    if (!this.loaded.size || this.riding || this.drive) return;
    const P = this.player, walk = this.mode === 'walk';
    const lp = this._bdV || (this._bdV = new THREE.Vector3()), q = this._bdQ || (this._bdQ = new THREE.Quaternion());
    const fw = this._bdF || (this._bdF = new THREE.Vector3()), vl = this._bdW || (this._bdW = new THREE.Vector3());
    for (const e of this.loaded.values()) {
      const doors = e.apt.balconyDoors;
      if (!doors || !doors.length || !e.apt.group) continue;
      this._bdLocal(e, P.pos, lp);
      // forward / velocity / glide heading in unit-local (the apartment group is only rotated about y)
      q.copy(e.apt.group.quaternion).invert();
      fw.set(-Math.sin(P.yaw), 0, -Math.cos(P.yaw)).applyQuaternion(q);
      vl.copy(P.vel); if (this.glide) vl.set(this.glide.x - P.pos.x, 0, this.glide.z - P.pos.z).normalize().multiplyScalar(1.2);
      vl.applyQuaternion(q);
      for (const d of doors) {
        if (typeof d.toggle !== 'function') continue;
        const s = this._bdS(d), dist = this._bdDist(d, lp) - doorG(d).t / 2 + 0.1;
        if (s.hold && dist > BD_REARM_R) s.hold = false;
        if (!d.open) s.auto = false;
        if (!d.open || (dist < BD_OPEN_R && this._bdCur(e, d).some(c => !c.open))) {
          if (!walk || s.hold || dist > BD_HINT_R) continue;
          let toward = dist < 0.35 + doorG(d).t / 2;
          if (!toward) {
            const tw = this._bdToward(d, lp);
            toward = !tw || fw.x * tw[0] + fw.z * tw[1] > 0.3 || vl.x * tw[0] + vl.z * tw[1] > 0.25;
          }
          if (!toward) continue;
          if (d.open) { this._bdCurtains(e, d); continue; }      // open door behind a drawn curtain: draw it back
          if (!this._bdHinted) { this._bdHinted = true; this._toast(this.t('walk.balconyDoorHint'), 3600); }
          if (dist < BD_OPEN_R) { this._bdOpen(e, d, true); this._click?.(0.25); }
        } else if (s.auto) {
          if (dist > BD_CLOSE_R) { s.far += dt; if (s.far > BD_CLOSE_S) { s.auto = false; s.far = 0; try { d.toggle(false); } catch (err) { console.warn('[walk] balcony door', err); } } }
          else s.far = 0;
        }
      }
    }
  }
  // Which balcony door does a picked action belong to? (its collider / a leaf, or a curtain hanging right in front of one)
  _balconyDoorOf(a, hit) {
    const act = a && a.action; if (!act || act.type !== 'aptDoor') return null;
    const e = this.loaded.get(act.unitId); if (!e || !e.apt.balconyDoors) return null;
    if (act.part === 'balconyDoor') { const d = e.apt.balconyDoors.find(x => x.id === act.door); return d ? { e, d } : null; }
    if (!act.curtain || act.part === 'curtainSwitch' || !hit) return null;
    const lp = this._bdLocal(e, hit.point);
    const d = e.apt.balconyDoors.find(x => { if (Math.abs(lp.y - (x.y || 0) - 1.2) > 1.6) return false; const g = doorG(x), rx = lp.x - g.p[0], rz = lp.z - g.p[1]; return Math.abs(rx * g.dir[0] + rz * g.dir[1]) < g.hw + 0.7 && Math.abs(rx * g.n[0] + rz * g.n[1]) < g.t / 2 + 0.6; });
    return d ? { e, d } : null;
  }
  // Tap on a leaf / the glass / the handle, from the room or from the balcony: toggle. A door the user opened stays open.
  _tapBalconyDoor(a) {
    const bd = this._balconyDoorOf(a, a.hit);
    this._click?.(0.35);
    if (!bd) return this._toggleDoor(a.obj);
    const { e, d } = bd, s = this._bdS(d);
    if (d.open) { s.auto = false; s.far = 0; s.hold = true; return d.toggle(false); }
    this._bdOpen(e, d, false);
  }
  // Teleported onto the balcony / terrace (start=balcony, room chips): the door of that outdoor space (else the nearest
  // door of that level) is open.
  _openBalconyDoorAt(pos, room = null) {
    const e = this._aptAt(pos) || (this.unit && this.loaded.get(this.unit.id));
    if (!e || !e.apt.balconyDoors || !e.apt.balconyDoors.length) return;
    const lp = this._bdLocal(e, pos);
    let best = null, bd = Infinity;
    for (const d of e.apt.balconyDoors) {
      if (typeof d.toggle !== 'function') continue;
      const own = room && room.id && Array.isArray(d.rooms) && d.rooms.includes(room.id);
      const k = this._bdDist(d, lp) - (own ? 100 : 0); if (k < bd) { bd = k; best = d; }
    }
    if (best) this._bdOpen(e, best, false, true);
    else if (typeof e.apt.openBalconyDoor === 'function') { try { e.apt.openBalconyDoor(0); } catch (err) { console.warn('[walk] balcony door', err); } }
  }
  // Glide through door d of apartment e towards the other side (hit = world point tapped on the door). Any wall
  // direction: the way points lie on the door's own normal.
  _glideThroughDoor(e, d, hit) {
    const g = doorG(d), lp = this._bdLocal(e, this.player.pos);
    const al = q => (q.x - g.p[0]) * g.dir[0] + (q.z - g.p[1]) * g.dir[1], ac = q => (q.x - g.p[0]) * g.n[0] + (q.z - g.p[1]) * g.n[1];
    const side = ac(lp) < 0 ? 1 : -1, m = Math.max(0, g.hw - Math.min(0.42, g.hw - 0.05));
    const sa = Math.max(-m, Math.min(m, hit ? al(this._bdLocal(e, hit)) : al(lp)));
    this._bdOpen(e, d, !d.open ? true : this._bdS(d).auto);
    const w = (a, c) => { const p = e.apt.group.localToWorld(new THREE.Vector3(g.p[0] + g.dir[0] * a + g.n[0] * c, d.y || 0, g.p[1] + g.dir[1] * a + g.n[1] * c)); return [p.x, p.z]; };
    const pts = [];
    if (Math.abs(ac(lp)) > g.t / 2 + 0.45 && Math.abs(al(lp) - sa) > 0.2) pts.push(w(sa, -side * (g.t / 2 + 0.32)));
    pts.push(w(sa, side * (g.t / 2 + 0.6)));
    this.glide = { x: pts[0][0], z: pts[0][1], t: 0, stuck: 0, door: false, next: pts.slice(1) };
  }
  // A glide whose target lies on the other side of a balcony / terrace door (room → outdoor space or back) is routed
  // through that door, which opens on the way. Box-built flats only — a flat with a real interior plans its routes on
  // its walkable grid (_glideNav). Returns true when it took the glide over.
  _glideViaBalconyDoor(x, z) {
    const P = this.player.pos;
    const e = this._aptAt(P); if (!e || !e.apt.balconyDoors || !e.apt.balconyDoors.length) return false;
    const lp = this._bdLocal(e, P), lt = this._bdLocal(e, new THREE.Vector3(x, P.y, z));
    let best = null, cost = Infinity, bs = 0;
    for (const d of e.apt.balconyDoors) {
      if (typeof d.toggle !== 'function' || Math.abs(lp.y - (d.y || 0)) > 1.3) continue;
      const g = doorG(d), c0 = (lp.x - g.p[0]) * g.n[0] + (lp.z - g.p[1]) * g.n[1], c1 = (lt.x - g.p[0]) * g.n[0] + (lt.z - g.p[1]) * g.n[1];
      if (c0 * c1 >= 0) continue;                                          // same side: no door involved
      const k = c0 / (c0 - c1), ix = lp.x + (lt.x - lp.x) * k, iz = lp.z + (lt.z - lp.z) * k;
      const m = Math.max(0, g.hw - Math.min(0.42, g.hw - 0.05)), ia = (ix - g.p[0]) * g.dir[0] + (iz - g.p[1]) * g.dir[1], sa = Math.max(-m, Math.min(m, ia));
      if (Math.abs(ia) > g.hw + 3.5) continue;                             // the wall line is crossed far from this door
      const cu = g.p[0] + g.dir[0] * sa, cv = g.p[1] + g.dir[1] * sa;
      const c = Math.hypot(cu - lp.x, cv - lp.z) + Math.hypot(lt.x - cu, lt.z - cv);
      if (c < cost) { cost = c; best = d; bs = sa; }
    }
    if (!best) return false;
    const d = best, g = doorG(d), c0 = (lp.x - g.p[0]) * g.n[0] + (lp.z - g.p[1]) * g.n[1], side = c0 < 0 ? 1 : -1;
    this._bdOpen(e, d, !d.open ? true : this._bdS(d).auto);
    const w = (a, c) => { const p = e.apt.group.localToWorld(new THREE.Vector3(g.p[0] + g.dir[0] * a + g.n[0] * c, d.y || 0, g.p[1] + g.dir[1] * a + g.n[1] * c)); return [p.x, p.z]; };
    const pts = [];
    if (Math.abs(c0) > g.t / 2 + 0.45) pts.push(w(bs, -side * (g.t / 2 + 0.32)));
    pts.push(w(bs, side * (g.t / 2 + 0.35)));
    if (Math.abs((lt.x - g.p[0]) * g.n[0] + (lt.z - g.p[1]) * g.n[1]) > g.t / 2 + 0.4) pts.push([x, z]);
    this.glide = { x: pts[0][0], z: pts[0][1], t: 0, stuck: 0, door: false, next: pts.slice(1) };
    return true;
  }

  // ======================= routes inside a flat (real interiors) =======================
  // A walkable grid of one loaded flat, in its unit frame: for every 8 cm cell the distance to the nearest solid
  // (the builder's collider boxes: walls, glazing, railings, furniture — NOT the doors, which open) and whether a
  // walkable floor lies under it. Routes are planned on it (A*, straightened), so a tap on any floor of the flat, a
  // room chip or a tap on a door leads there through the real openings, whatever the direction of the walls.
  _navOf(e) {
    if (e.nav !== undefined) return e.nav;
    e.nav = null;
    const apt = e.apt; if (!apt || !apt.group || !apt.real) return null;
    const B = this._aptBox(e), c = NAV_CELL, u0 = B.u0 - 0.3, v0 = Math.min(B.v0, 0) - 0.3;
    const nu = Math.ceil((B.u1 + 0.3 - u0) / c), nv = Math.ceil((B.v1 + 0.3 - v0) / c);
    if (!(nu > 2 && nv > 2) || nu * nv > 400000) return null;
    const clr = new Float32Array(nu * nv).fill(0.8), ok = new Uint8Array(nu * nv);
    apt.group.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(apt.group.matrixWorld).invert(), M = new THREE.Matrix4(), cc = new THREE.Vector3(), ex = new THREE.Vector3(), ey = new THREE.Vector3(), ez = new THREE.Vector3(), hs = new THREE.Vector3();
    for (const s of this.solids) {
      if (s.src !== e.src) continue;
      const o = s.o, ud = o.userData || {};
      if (ud.balconyDoor || ud.interiorDoor || ud.doorLeaf || typeof ud.toggle === 'function' || ud.solid === false) continue;
      if (apt.sofaBed && o === apt.sofaBed.bedCollider) continue;          // (the floor of the opened bed: a mover, stamped by _navNow)
      const geo = o.geometry; if (!geo) continue;
      if (!geo.boundingBox) geo.computeBoundingBox();
      M.multiplyMatrices(inv, o.matrixWorld);
      geo.boundingBox.getCenter(cc).applyMatrix4(M); geo.boundingBox.getSize(hs).multiplyScalar(0.5);
      ex.set(hs.x, 0, 0).transformDirection(M); ey.set(0, 1, 0).transformDirection(M); ez.set(0, 0, 1).transformDirection(M);
      const sx = Math.hypot(M.elements[0], M.elements[1], M.elements[2]) * hs.x, sy = Math.hypot(M.elements[4], M.elements[5], M.elements[6]) * hs.y, sz = Math.hypot(M.elements[8], M.elements[9], M.elements[10]) * hs.z;
      // half extents of the box projected on the floor plane (the colliders are upright boxes turned about y)
      const y0 = cc.y - (Math.abs(ey.y) * sy + Math.abs(ex.y) * sx + Math.abs(ez.y) * sz), y1 = 2 * cc.y - y0;
      if (!RAY_HEIGHTS.some(h => h >= y0 && h <= y1)) continue;            // the walker's rays (0.3 / 1.0 / 1.6 m) pass over or under it
      const ax = ex.x, az = ex.z, bx = ez.x, bz = ez.z, R = Math.abs(ax) * sx + Math.abs(bx) * sz + 0.8, Rz = Math.abs(az) * sx + Math.abs(bz) * sz + 0.8;
      const i0 = Math.max(0, Math.floor((cc.x - R - u0) / c)), i1 = Math.min(nu - 1, Math.ceil((cc.x + R - u0) / c)), j0 = Math.max(0, Math.floor((cc.z - Rz - v0) / c)), j1 = Math.min(nv - 1, Math.ceil((cc.z + Rz - v0) / c));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const rx = u0 + (i + 0.5) * c - cc.x, rz = v0 + (j + 0.5) * c - cc.z;
        const da = Math.max(0, Math.abs(rx * ax + rz * az) - sx), db = Math.max(0, Math.abs(rx * bx + rz * bz) - sz), dd = Math.hypot(da, db), k = j * nu + i;
        if (dd < clr[k]) clr[k] = dd;
      }
    }
    // walkable floor under the cell (the flat's own floor colliders: rooms, thresholds, decks)
    const floors = this.floors.filter(f => f.src === e.src).map(f => f.o), y = floorY(e.unit.building, e.unit.floor), wp = new THREE.Vector3();
    const rmin = NAV_R[NAV_R.length - 1];
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const k = j * nu + i; if (clr[k] < rmin) continue;
      wp.set(u0 + (i + 0.5) * c, 0, v0 + (j + 0.5) * c).applyMatrix4(apt.group.matrixWorld);
      if (this._floorAt(wp.x, y, wp.z, floors) !== null) ok[k] = 1;
    }
    return (e.nav = { u0, v0, nu, nv, c, clr, ok, cur: clr });
  }
  // nearest walkable cell (clearance ≥ R) to a unit-local point, within `far` metres; −1 when none
  // The entrance leaf is the one solid of a flat that moves: where it stands NOW (shut in its opening, or open — into
  // the hall, or into the flat's entrance room for the layouts drawn that way) is stamped on a copy of the clearances.
  _navNow(e, N) {
    N.cur = N.clr;
    const leaf = e.apt.doorLeaf, sb = e.apt.sofaBed, movers = [];
    if (leaf && leaf.geometry && leaf.userData.solid !== false) movers.push(leaf);
    // … and the floor an opened sofa-bed takes (its collider is solid only while the bed is open)
    if (sb && sb.bedCollider && sb.bedCollider.userData.solid !== false) movers.push(sb.bedCollider);
    let cur = null;
    for (const o of movers) {
      const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox();
      o.updateWorldMatrix(true, false);
      const M = new THREE.Matrix4().copy(e.apt.group.matrixWorld).invert().multiply(o.matrixWorld);
      const cc = g.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(M), hs = g.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      const ex = new THREE.Vector3(1, 0, 0).transformDirection(M), ez = new THREE.Vector3(0, 0, 1).transformDirection(M);
      const sx = Math.hypot(M.elements[0], M.elements[1], M.elements[2]) * hs.x, sz = Math.hypot(M.elements[8], M.elements[9], M.elements[10]) * hs.z;
      const R = Math.abs(ex.x) * sx + Math.abs(ez.x) * sz + 0.8, Rz = Math.abs(ex.z) * sx + Math.abs(ez.z) * sz + 0.8, c = N.c, nu = N.nu, nv = N.nv;
      const i0 = Math.max(0, Math.floor((cc.x - R - N.u0) / c)), i1 = Math.min(nu - 1, Math.ceil((cc.x + R - N.u0) / c)), j0 = Math.max(0, Math.floor((cc.z - Rz - N.v0) / c)), j1 = Math.min(nv - 1, Math.ceil((cc.z + Rz - N.v0) / c));
      if (i1 < i0 || j1 < j0) continue;
      cur = cur || (N.cur = N.clr.slice());
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const rx = N.u0 + (i + 0.5) * c - cc.x, rz = N.v0 + (j + 0.5) * c - cc.z;
        const dd = Math.hypot(Math.max(0, Math.abs(rx * ex.x + rz * ex.z) - sx), Math.max(0, Math.abs(rx * ez.x + rz * ez.z) - sz)), k = j * nu + i;
        if (dd < cur[k]) cur[k] = dd;
      }
    }
  }
  // ---- the sofa-bed of a one-room flat (apt.sofaBed). A flat is entered with the bed OPEN (e._sbIntro = 'open'); when
  // the visitor first stands in its living room the bed folds by itself into the sofa ('folding' → 'done', a hint
  // follows); from then on a tap / the action key toggles it, a chip names the action when near. Leaving the flat
  // (or a new enter()) brings the opening state back. Capture tools (opts.pano === false) and opts.sofaIntro === false
  // keep the builder's default: a closed sofa. Tests: walk._sofaAuto = false holds the bed open.
  _sofaIntroOn() { return this.opts.sofaIntro !== false && this.opts.pano !== false; }
  _sofaInit(e, keep = null) {
    const sb = e && e.apt && e.apt.sofaBed;
    if (!sb || sb.fixed || typeof sb.toggle !== 'function') return;
    e._sbAway = 0; e._sbT = 0; e._sbElse = false;
    try {
      if (keep) { sb.toggle(!!keep.open, { instant: true }); e._sbIntro = 'done'; }          // (a style change: as it was)
      else if (!this._sofaIntroOn()) e._sbIntro = 'done';
      else { sb.toggle(true, { instant: true }); e._sbIntro = 'open'; }
    } catch (err) { console.warn('[walk] sofa-bed', err); e._sbIntro = 'done'; }
  }
  // every loaded sofa-bed back to its opening state (a fresh enter())
  _sofaReset() { for (const e of this.loaded.values()) this._sofaInit(e); if (this._sofaNear) this._sofaChipText(this._sofaNear); }
  // the self-folding: once, slowly (1.8 s), then the hint
  _sofaFold(e, sb) {
    e._sbIntro = 'folding';
    Promise.resolve(sb.toggle(false, { dur: 1800 })).then(() => {
      if (this.disposed || e._sbIntro !== 'folding' || this.loaded.get(e.unit.id) !== e) return;
      e._sbIntro = 'done';
      if (this._sofaNear === sb) this._sofaChipText(sb);
      if (!sb.open && this.el && !this._pano && this._aptAt(this.player.pos) === e) this._toast(this.t('walk.sofa.hint'), 4200);
    });
  }
  _sofaToggle(unitId, open) {
    const e = this.loaded.get(unitId), sb = e && e.apt.sofaBed;
    if (!sb || typeof sb.toggle !== 'function' || sb.fixed) return;
    const want = open === undefined ? !sb.open : !!open;
    e._sbIntro = 'done';                                   // the visitor took over: no self-folding any more
    if (want === sb.open) return;
    this._click?.(0.3);
    const p = sb.toggle(want);
    this._sofaChipText(sb);
    if (want) { try { this._sofaClear(e, sb); } catch (err) { console.warn('[walk] sofa-bed', err); } }
    return p;
  }
  // The bed opens where the visitor stands (or shuts them into a corner behind it): move them to the nearest free
  // place of the flat from which the rest of it can still be walked to.
  _sofaClear(e, sb) {
    const P = this.player, uv = e.apt.group.worldToLocal(P.pos.clone());
    if (Math.abs(uv.y) > 1.2 || !this._aptAt(P.pos)) return;
    const inR = (R, x, z, pad) => { const rx = x - R.c[0], rz = z - R.c[1]; return Math.abs(rx * R.d[0] + rz * R.d[1]) < R.hl + pad && Math.abs(-rx * R.d[1] + rz * R.d[0]) < R.hw + pad; };
    const N = this._navOf(e), room = (e.apt.rooms || []).find(r => r.id === sb.room), goal = room && (room.stand || room.center);
    const routed = (x, z) => !N || !goal || !!this._navRoute(e, [x, z], goal, 0.5);
    const onBed = inR(sb.bed, uv.x, uv.z, RADIUS + 0.04);
    if (!onBed && (this.glide || routed(uv.x, uv.z))) return;
    this.glide = null;
    let best = null, bd = Infinity;
    if (N) {
      this._navNow(e, N);
      const R = NAV_R[1], m = Math.ceil(3.2 / N.c), ci = Math.floor((uv.x - N.u0) / N.c), cj = Math.floor((uv.z - N.v0) / N.c);
      const cand = [];
      for (let dj = -m; dj <= m; dj++) for (let di = -m; di <= m; di++) {
        const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= N.nu || j >= N.nv) continue;
        const k = j * N.nu + i; if (!N.ok[k] || N.cur[k] < R) continue;
        cand.push([di * di + dj * dj, N.u0 + (i + 0.5) * N.c, N.v0 + (j + 0.5) * N.c]);
      }
      cand.sort((a, b) => a[0] - b[0]);
      let tries = 0;
      for (const [d2, x, z] of cand) { if (inR(sb.bed, x, z, RADIUS + 0.06)) continue; if (++tries > 40) break; if (routed(x, z)) { best = [x, z]; bd = d2; break; } }
    }
    if (!best && goal) best = [goal[0], goal[1]];
    if (!best) return;
    const w = e.apt.group.localToWorld(new THREE.Vector3(best[0], uv.y, best[1])), from = P.pos.clone();
    P.vel.set(0, 0, 0);
    tween(260, k => { if (this.disposed) return; P.pos.x = from.x + (w.x - from.x) * k; P.pos.z = from.z + (w.z - from.z) * k; });
  }
  _sofaChipText(sb) { const el = this.el && this.el.sofaChip; if (el) el.querySelector('.lbl').textContent = this.t(sb.open ? 'walk.sofa.close' : 'walk.sofa.open'); }
  // every ¼ s: the self-folding of the bed the flat is entered with; the chip while the visitor stands near the sofa
  // and looks its way; the opening state comes back once the visitor has left the flat
  _sofaWatch() {
    const now = performance.now(); if (now - (this._sfT || 0) < 250) return; this._sfT = now;
    const el = this.el && this.el.sofaChip; if (!el) return;
    let show = null;
    const P = this.player, inApt = !this.drive && !this.riding ? this._aptAt(P.pos) : null, here = this.mode === 'walk' && !this._pano ? inApt : null;
    const seen = !this._pano && !!this.el.loading && this.el.loading.classList.contains('hide') && !(this.el.help && this.el.help.classList.contains('show'));
    for (const e of this.loaded.values()) {
      const sb = e.apt.sofaBed; if (!sb || sb.fixed) continue;
      if (e !== inApt) {
        // the visitor is gone for 1.5 s: the bed opens again for the next entry (out of sight at once, else as a movement)
        if (e._sbIntro && e._sbIntro !== 'open' && this._sofaIntroOn() && now - (e._sbAway || (e._sbAway = now)) > 1500) {
          const c = e.apt.group.localToWorld(new THREE.Vector3(sb.footprint.c[0], 0, sb.footprint.c[1]));
          e._sbAway = 0; e._sbT = 0; e._sbElse = false; e._sbIntro = 'open';
          sb.toggle(true, { instant: Math.hypot(c.x - P.pos.x, c.z - P.pos.z) > 5 || Math.abs(c.y - P.pos.y) > 1.6 });
        }
        continue;
      }
      e._sbAway = 0;
      const uv = e.apt.group.worldToLocal(P.pos.clone());
      if (e._sbIntro === 'open' && this._sofaAuto !== false) {
        // in the living room (walked in: a short beat; placed there: 1.2 s, so that the bed is seen) → it folds
        const sp = e.apt.real ? this._aptSpace(e, uv.x, uv.z) : null;
        if (!sp || sp.id !== sb.room) { e._sbElse = true; e._sbT = 0; }
        else if (seen) { if (!e._sbT) e._sbT = now + (e._sbElse ? 450 : 1200); else if (now >= e._sbT) this._sofaFold(e, sb); }
      }
      if (e !== here) continue;
      const R = sb.open ? sb.footprint : sb.closed;
      const rx = uv.x - R.c[0], rz = uv.z - R.c[1], a = rx * R.d[0] + rz * R.d[1], b = -rx * R.d[1] + rz * R.d[0];
      const dx = Math.max(0, Math.abs(a) - R.hl), dz = Math.max(0, Math.abs(b) - R.hw), dist = Math.hypot(dx, dz);
      if (dist > 1.5) continue;
      // looking towards it (the flat is only turned about y)
      const q = e.apt.group.quaternion.clone().invert(), fw = new THREE.Vector3(-Math.sin(P.yaw), 0, -Math.cos(P.yaw)).applyQuaternion(q);
      const L = Math.hypot(rx, rz) || 1;
      if (dist > 0.05 && -(fw.x * rx + fw.z * rz) / L < 0.35) continue;
      show = { e, sb };
    }
    if (show) { if (this._sofaNear !== show.sb) { this._sofaNear = show.sb; this._sofaUnit = show.e.unit.id; this._sofaChipText(show.sb); el.classList.add('show'); } }
    else if (this._sofaNear) { this._sofaNear = null; this._sofaUnit = null; el.classList.remove('show'); }
  }
  _navSnap(N, u, v, R, far = 0.7) {
    const ci = Math.floor((u - N.u0) / N.c), cj = Math.floor((v - N.v0) / N.c), m = Math.ceil(far / N.c);
    let best = -1, bd = Infinity;
    for (let dj = -m; dj <= m; dj++) for (let di = -m; di <= m; di++) {
      const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= N.nu || j >= N.nv) continue;
      const k = j * N.nu + i; if (!N.ok[k] || N.cur[k] < R) continue;
      const d = di * di + dj * dj; if (d < bd) { bd = d; best = k; }
    }
    return best;
  }
  // Route between two unit-local points → [[u, v], …] (the start excluded), or null. Tried with a comfortable body
  // radius first, then tighter ones (NAV_R).
  _navRoute(e, from, to, snapFar = 0.7) {
    const N = this._navOf(e); if (!N) return null;
    this._navNow(e, N);
    // the goal itself first (a tight place — a 0.95 m wide WC — is reached with the tighter radius rather than
    // "reached" at its door with the comfortable one); only then a goal up to snapFar away
    for (const far of [0.17, snapFar]) for (const R of NAV_R) {
      const a = this._navSnap(N, from[0], from[1], R, 0.5), b = this._navSnap(N, to[0], to[1], R, far);
      if (a < 0 || b < 0) continue;
      const path = this._navAstar(N, a, b, R); if (!path) continue;
      const P = k => [N.u0 + (k % N.nu + 0.5) * N.c, N.v0 + (Math.floor(k / N.nu) + 0.5) * N.c];
      // straighten: keep a node only where the straight line to the next kept one would leave the free cells
      const free = (p, q) => { const L = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.ceil(L / (N.c * 0.5))); for (let s = 1; s < n; s++) { const x = p[0] + (q[0] - p[0]) * s / n, z = p[1] + (q[1] - p[1]) * s / n, k = Math.floor((z - N.v0) / N.c) * N.nu + Math.floor((x - N.u0) / N.c); if (!N.ok[k] || N.cur[k] < R) return false; } return true; };
      const pts = path.map(P), out = [];
      let cur = [from[0], from[1]], i = 0;
      if (!free(cur, pts[0])) { out.push(pts[0]); cur = pts[0]; }
      while (i < pts.length - 1) {
        let j = pts.length - 1;
        while (j > i + 1 && !free(cur, pts[j])) j--;
        out.push(pts[j]); cur = pts[j]; i = j;
      }
      if (!out.length) out.push(pts[pts.length - 1]);
      const last = out[out.length - 1];
      const tk = Math.floor((to[1] - N.v0) / N.c) * N.nu + Math.floor((to[0] - N.u0) / N.c);
      if (N.ok[tk] && N.cur[tk] >= R && free(last, to)) { if (Math.hypot(last[0] - to[0], last[1] - to[1]) < 0.25) out[out.length - 1] = [to[0], to[1]]; else out.push([to[0], to[1]]); }
      return { pts: out, R };
    }
    return null;
  }
  _navAstar(N, a, b, R) {
    if (a === b) return [b];
    const { nu, nv, ok } = N, clr = N.cur || N.clr, n = nu * nv;
    const g = new Float32Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
    const bi = b % nu, bj = Math.floor(b / nu), h = k => { const di = Math.abs(k % nu - bi), dj = Math.abs(Math.floor(k / nu) - bj); return (di + dj) + (Math.SQRT2 - 2) * Math.min(di, dj); };
    const heap = [], hk = [];                         // binary heap of [f, cell]
    const push = (f, k) => { let i = heap.length; heap.push(f); hk.push(k); while (i > 0) { const p = (i - 1) >> 1; if (heap[p] <= f) break; heap[i] = heap[p]; hk[i] = hk[p]; i = p; } heap[i] = f; hk[i] = k; };
    const pop = () => { const k = hk[0], lf = heap.pop(), lk = hk.pop(), m = heap.length; if (m) { let i = 0; for (;;) { let c1 = 2 * i + 1; if (c1 >= m) break; if (c1 + 1 < m && heap[c1 + 1] < heap[c1]) c1++; if (heap[c1] >= lf) break; heap[i] = heap[c1]; hk[i] = hk[c1]; i = c1; } heap[i] = lf; hk[i] = lk; } return k; };
    g[a] = 0; push(h(a), a);
    const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1];
    while (heap.length) {
      const k = pop(); if (closed[k]) continue; closed[k] = 1;
      if (k === b) { const path = []; for (let q = b; q !== -1; q = from[q]) path.push(q); return path.reverse(); }
      const i = k % nu, j = Math.floor(k / nu);
      for (let d = 0; d < 8; d++) {
        const x = i + DI[d], y = j + DJ[d]; if (x < 0 || y < 0 || x >= nu || y >= nv) continue;
        const q = y * nu + x; if (closed[q] || !ok[q] || clr[q] < R) continue;
        if (d > 3 && (!ok[j * nu + x] || clr[j * nu + x] < R || !ok[y * nu + i] || clr[y * nu + i] < R)) continue;   // no cutting of corners
        const cost = g[k] + (d > 3 ? Math.SQRT2 : 1) * (1 + Math.max(0, R + 0.2 - clr[q]) * 4);                     // keep off the walls where there is room
        if (cost < g[q]) { g[q] = cost; from[q] = k; push(cost + h(q), q); }
      }
    }
    return null;
  }
  // Glide to a world point of the flat we stand in along a planned route (doors on the way open). true = taken over.
  _glideNav(x, z) {
    const P = this.player.pos, e = this._aptAt(P);
    if (!e || !e.apt.real) return false;
    const lp = this._bdLocal(e, P), lt = this._bdLocal(e, new THREE.Vector3(x, P.y, z));
    const B = this._aptBox(e);
    if (lt.x < B.u0 - 0.3 || lt.x > B.u1 + 0.3 || lt.z < Math.min(B.v0, 0.05) || lt.z > B.v1 + 0.3) return false;
    const r = this._navRoute(e, [lp.x, lp.z], [lt.x, lt.z]);
    if (!r || !r.pts.length) return false;
    // doors whose opening the route crosses open now (a closed leaf is no obstacle of the grid)
    const chain = [[lp.x, lp.z], ...r.pts];
    for (const d of [...(e.apt.balconyDoors || []), ...(e.apt.interiorDoors || [])]) {
      if (d.open || typeof d.toggle !== 'function') continue;
      const g = doorG(d);
      for (let i = 1; i < chain.length; i++) {
        const c0 = (chain[i - 1][0] - g.p[0]) * g.n[0] + (chain[i - 1][1] - g.p[1]) * g.n[1], c1 = (chain[i][0] - g.p[0]) * g.n[0] + (chain[i][1] - g.p[1]) * g.n[1];
        if (c0 * c1 > 0) continue;
        const k = Math.abs(c0) / (Math.abs(c0) + Math.abs(c1) || 1), ia = (chain[i - 1][0] + (chain[i][0] - chain[i - 1][0]) * k - g.p[0]) * g.dir[0] + (chain[i - 1][1] + (chain[i][1] - chain[i - 1][1]) * k - g.p[1]) * g.dir[1];
        if (Math.abs(ia) <= g.hw + 0.05) { if (d.type === 'balcony' || !d.type) this._bdOpen(e, d, true); else { try { d.toggle(true); } catch (err) { console.warn('[walk] door', err); } } break; }
      }
    }
    const W = r.pts.map(q => { const p = e.apt.group.localToWorld(new THREE.Vector3(q[0], 0, q[1])); return [p.x, p.z]; });
    this.glide = { x: W[0][0], z: W[0][1], t: 0, stuck: 0, door: false, next: W.slice(1), nav: true };
    return true;
  }

  // Test hook (tools/test-site.py): walk to a world point with the real frame update (movement, collisions, slide,
  // doors) run synchronously at 30 fps — no rendering. Returns how the walk ended.
  _simWalk(x, z, { direct = false, maxS = 40, tol = 0.3 } = {}) {
    const P = this.player, dt = 1 / 30;
    this.keys.clear(); P.vel.set(0, 0, 0);
    this._glideTo(x, z, direct);
    const routed = !!(this.glide && this.glide.nav);
    let steps = 0, len = 0, px = P.pos.x, pz = P.pos.z;
    const hud = this._lastHud, map = this._lastMap;
    while (this.glide && steps < maxS * 30) {
      this._lastHud = this._lastMap = performance.now();          // no HUD / minimap work while simulating
      this._update(dt); steps++;
      len += Math.hypot(P.pos.x - px, P.pos.z - pz); px = P.pos.x; pz = P.pos.z;
    }
    this._lastHud = hud; this._lastMap = map;
    const left = Math.hypot(P.pos.x - x, P.pos.z - z);
    P.vel.set(0, 0, 0); this.glide = null;
    return { ok: left <= tol, left: +left.toFixed(3), steps, len: +len.toFixed(2), routed };
  }
  // Blocked by a closed apartment door → tell the user to tap it (throttled).
  _doorHint(known = false) {
    const now = performance.now(); if (now - (this._doorHintT || 0) < 5000) return;
    if (known) { this._doorHintT = now; this._toast(this.t('walk.tapDoor'), 2400); return; }
    const P = this.player, dir = new THREE.Vector3(-Math.sin(P.yaw), 0, -Math.cos(P.yaw));
    const o = new THREE.Vector3(P.pos.x, P.pos.y + 1.0, P.pos.z);
    const hit = this._cast(this._solidsNear(P.pos, 1.6), o, dir, 1.1)[0];
    if (!hit) return;
    let x = hit.object, door = false;
    while (x) { const ud = x.userData || {}; if (ud.doorLeaf || (ud.action && ud.action.type === 'aptDoor')) { door = true; break; } x = x.parent; }
    if (!door) return;
    this._doorHintT = now; this._toast(this.t('walk.tapDoor'), 2400);
  }
  // Entering the car on foot → turn to the panel; leaving it → restore the view and free the car.
  _carWatch() {
    if (this.busy || this.riding) return;
    const inf = this._carOf(this.player.pos);
    if (inf && inf !== this._inCarInf) {
      this._occupy(inf);
      this.busy = true; this.glide = null; this.player.vel.set(0, 0, 0);
      this._facePanel(inf, 900).finally(() => { this.busy = false; });
      this._renderLiftPanel();
    } else if (!inf && this._inCarInf) {
      this._occupy(null);
      this._liftLeft();                                         // V10-lift: calls cleared, music fades out
      this._zoomForPanel(false, 600);
      this._renderLiftPanel();
    }
  }

  // ======================= where am I =======================
  _unitUV(pos) {
    if (!this.unit || this.bId !== this.unit.building) return null;
    const [lx, lz] = worldToLocal(this.unit.building, pos.x, pos.z);
    const [u, v] = localToUnit(this.unit, lx, lz);
    const dy = pos.y - floorY(this.unit.building, this.unit.floor);
    if (dy < -0.6 || dy > 1.6) return null;          // another storey (every flat is on one level)
    return { u, v, level: 0 };
  }
  _currentRoom() {
    const uv = this._unitUV(this.player.pos);
    if (!uv || !this.rooms) return null;
    const cur = this.loaded.get(this.unit.id);
    if (cur && cur.apt.real) return this._aptSpace(cur, uv.u, uv.v);
    const B = cur ? this._aptBox(cur) : { u0: 0, u1: this.unit.width, v1: this.unit.depth };
    if (uv.u < B.u0 - 0.05 || uv.u > B.u1 + 0.05 || uv.v < 0.02 || uv.v > B.v1 + 0.6) return null;
    const cand = this.rooms;
    const hit = cand.find(r => r.poly && pointInPoly([uv.u, uv.v], r.poly));
    if (hit) return hit;
    if (uv.v > this.unit.depth || uv.u < 0 || uv.u > this.unit.width) return cand.find(r => OUTDOOR.has(r.kind)) || null;
    let best = null, bd = Infinity;
    for (const r of cand) { const d = Math.hypot(r.center[0] - uv.u, r.center[1] - uv.v); if (d < bd) { bd = d; best = r; } }
    return best;
  }
  _placeTitle(room, inf, outside, fl) {
    // V18: GT VILNYI out in the city → the game's name and the street (Ukrainian street names of OpenStreetMap)
    if (this.drive && this._gtInfo && Math.hypot(this.drive.ctl.x - SITE_CENTER[0], this.drive.ctl.z - SITE_CENTER[1]) > 300) {
      const M = this._city && this._city(), q = M && M.roadAt(this.drive.ctl.x, this.drive.ctl.z, 25, { car: true }), st = q && q.road && q.road.name ? q.road.name.uk : '';
      return 'GT VILNYI' + (st ? ' · ' + st : '');
    }
    if (room || this.drive || outside || this.floor == null) return null;   // in the apartment / outdoors → the unit title
    const bId = (inf && inf.bId) || this.bId || (this.unit && this.unit.building);
    const f = this.riding ? (this._liftFloorNow ?? this.floor) : this.floor;
    const parts = [this._bName(bId), this._floorName(f)];
    if (this.riding || inf) parts.push(this.t('walk.lift'));
    else if (f !== -1) parts.push(this.t(isGround(f) ? 'walk.lobby' : 'walk.corridor'));
    return parts.filter(Boolean).join(' · ');
  }
  // "Будинок 1" — the tower's display number (BUILDINGS[b].no), never its internal id
  _bName(bId) { const b = BUILDINGS[bId]; return `${this.t('ul.building')} ${b ? b.no : bId}`; }
  // "Поверх 5" (floor 1 is the ground floor) · "Паркінг −1"
  _floorName(f) {
    if (f === -1) return `${this.t('walk.parking')} ${floorLabel(-1)}`;
    return `${this.t('walk.floor')} ${floorLabel(f)}`;
  }

  // ======================= HUD =======================
  _buildHud() {
    const h = document.createElement('div'); h.className = 'vw-hud';
    h.innerHTML = `
      <div class="vw-top">
        <div class="vw-title vw-panel"><div class="t1"></div><div class="t2"></div></div>
        <div class="vw-actions">
          <button class="vw-btn vw-ghost vw-icon vw-helpbtn" data-k="help" aria-label="help">?</button>
          <button class="vw-btn vw-ghost vw-photo" data-k="photo"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.6"/></svg><span class="lbl"></span></button>
          <button class="vw-btn vw-gold" data-k="reserve"><span class="lbl"></span><span class="vw-price"></span></button>
          <button class="vw-btn vw-ghost vw-icon vw-gear" data-k="gear" aria-expanded="false">${ICON_GEAR}</button>
          <button class="vw-btn vw-ghost vw-exit" data-k="exit"><span aria-hidden="true">✕</span><span class="lbl"></span></button>
        </div>
      </div>
      <div class="vw-tools vw-panel col">
        <div class="vw-seg" data-k="mode"><button data-m="walk"></button><button data-m="360"></button></div>
        <div class="vw-seg vw-time" data-k="time" role="group">${TIME_MODES.map(m => `<button data-t="${m}">${ICON_TIME[m]}<span></span></button>`).join('')}</div>
        <div class="vw-seg vw-zoom" data-k="zoom"><button data-z="-1">−</button><span class="zv"></span><button data-z="1">+</button></div>
        <button class="vw-tlabel st" data-k="dlabel"></button>
        <div class="vw-styles"></div>
        <button class="vw-tlabel st" data-k="flabel"></button>
        <div class="vw-styles vw-finish"></div>
        <button class="vw-prow" data-k="help"><i>?</i><span></span></button>
      </div>
      <div class="vw-map vw-panel"><canvas></canvas></div>
      <button class="vw-mapbtn vw-panel" data-k="map">${ICON_MAP}</button>
      <button class="vw-tandem vw-ghost" data-k="tandem" aria-pressed="false"><i aria-hidden="true"></i><span class="lbl"></span><b dir="ltr"></b></button>
      <div class="vw-lift vw-panel"><div class="hd"><span class="lt"></span><span class="ind"></span></div><div class="grid"></div></div>
      <button class="vw-floorsbtn vw-ghost" data-k="floors" aria-expanded="false"><span aria-hidden="true">⇅</span><span class="lbl"></span></button>
      <button class="vw-liftmusic vw-ghost" data-k="liftmusic" aria-pressed="true"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 18V6l10-2v12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="6.5" cy="18" r="2.5" fill="currentColor"/><circle cx="16.5" cy="16" r="2.5" fill="currentColor"/><path class="x" d="M3 3l18 18" stroke="currentColor" stroke-width="1.9"/></svg></button>
      <div class="vw-pad">
        <button class="u" data-p="u" aria-label="forward">▲</button><button class="l" data-p="l" aria-label="turn left">◀</button>
        <button class="r" data-p="r" aria-label="turn right">▶</button><button class="d" data-p="d" aria-label="back">▼</button>
      </div>
      <div class="vw-bottom"><div class="vw-row vw-rooms"></div><div class="vw-row vw-tp"></div></div>
      <div class="vw-center">
        <div class="vw-modes vw-panel" role="group" hidden><button data-vm="3d" aria-pressed="true"></button><button data-vm="real" aria-pressed="false"></button><span class="soon" role="status"></span></div>
        <div class="vw-light vw-panel" role="group">${TIME_MODES.map(m => `<button data-t="${m}">${ICON_TIME[m]}<span></span></button>`).join('')}</div>
      </div>
      <div class="vw-ucard vw-panel"><div class="ut"><div class="u1"></div><div class="u2"></div></div><button class="vw-btn vw-gold" data-k="ureserve"></button></div>
      <button class="vw-carchip vw-btn vw-gold" data-k="carenter"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M3.5 15.5v-3l2.2-4.6A2 2 0 0 1 7.5 6.8h9a2 2 0 0 1 1.8 1.1l2.2 4.6v3"/><path d="M2.8 15.5h18.4v2.4H2.8z"/><circle cx="7" cy="18.3" r="1.6"/><circle cx="17" cy="18.3" r="1.6"/><path d="M5.2 12.3h13.6"/></svg><span class="lbl"></span></button>
      <div class="vw-carops" role="group"><button class="vw-btn vw-ghost" data-k="cardoor"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M4 20V9l6-5h10v16z"/><path d="M4 11h16M15 14h2"/></svg></button><button class="vw-btn vw-ghost" data-k="carhorn"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10v4h3l6 4V6l-6 4z"/><path d="M16.5 9.5c1 .7 1.5 1.5 1.5 2.5s-.5 1.8-1.5 2.5M19 7c1.6 1.3 2.5 3 2.5 5s-.9 3.7-2.5 5"/></svg></button><button class="vw-btn vw-ghost" data-k="carflash"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M10 6c-4 0-6 2.5-6 6s2 6 6 6c1.5 0 2-1 2-6s-.5-6-2-6z"/><path d="M15 8h6M15 12h6M15 16h6"/></svg></button></div>
      <button class="vw-sofachip vw-btn vw-gold" data-k="sofabed"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M3 18v-6.5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2V18"/><path d="M3 15h18"/><path d="M6.5 9.5V8a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 17.5 8v1.5"/><path d="M5 18v1.5M19 18v1.5"/></svg><span class="lbl"></span></button>
      <div class="vw-drive">
        <div class="vw-dtop"><button class="vw-btn vw-ghost vw-ico" data-k="carlights"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 5.5C8 5.5 6 8.6 6 12s2 6.5 6.5 6.5c1.6 0 2.5-2.9 2.5-6.5s-.9-6.5-2.5-6.5z"/><path d="M17.5 8h4M17.5 12h4M17.5 16h4"/></svg></button><button class="vw-btn vw-ghost vw-ico" data-k="carsound"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path class="on" d="M15.5 9.2a4 4 0 0 1 0 5.6M18 7a7 7 0 0 1 0 10"/><path class="off" d="M16 9.5l5 5M21 9.5l-5 5"/></svg></button><button class="vw-btn vw-ghost" data-k="carview"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><span class="lbl"></span></button><button class="vw-btn vw-gold" data-k="carexit"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M3.5 15.5v-3l2.2-4.6A2 2 0 0 1 7.5 6.8h9a2 2 0 0 1 1.8 1.1l2.2 4.6v3"/><path d="M2.8 15.5h18.4v2.4H2.8z"/><circle cx="7" cy="18.3" r="1.6"/><circle cx="17" cy="18.3" r="1.6"/><path d="M5.2 12.3h13.6"/></svg><span class="lbl"></span></button></div>
        <div class="vw-spdo"><svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="vwgold" x1="0" x2="1"><stop offset="0" stop-color="#b88a3c"/><stop offset="1" stop-color="#f0d596"/></linearGradient></defs><circle class="bg" cx="50" cy="50" r="30"/><circle class="arc" cx="50" cy="50" r="30"/></svg><div class="num"><b class="spd">0</b><i>km/h</i></div><span class="lim" role="img"></span></div>
        <div class="vw-steer" data-pd="steer"><span class="l" aria-hidden="true">◀</span><span class="knob"></span><span class="r" aria-hidden="true">▶</span></div>
        <div class="vw-pedals"><button class="brake" data-pd="brake"><i></i><span></span></button><button class="gas" data-pd="gas"><i></i><span></span></button></div>
        <div class="vw-dhint vw-panel"></div>
      </div>
      <div class="vw-toast vw-panel"></div>
      <div class="vw-fade"></div>
      <div class="vw-help"><div class="card"><h3></h3><ul></ul><button class="vw-btn vw-gold" data-k="helpok"></button></div></div>
      <div class="vw-loading"><div class="ring"></div><div class="lt"></div></div>`;
    this.root.appendChild(h);
    const q = s => h.querySelector(s);
    this.el = {
      hud: h, t1: q('.t1'), t2: q('.t2'), reserve: q('[data-k=reserve]'), photo: q('[data-k=photo]'), exit: q('[data-k=exit]'), helpBtn: q('[data-k=help]'),
      tools: q('.vw-tools'), modeSeg: q('[data-k=mode]'), timeSeg: q('[data-k=time]'), dlabel: q('[data-k=dlabel]'), styles: q('.vw-styles'), flabel: q('[data-k=flabel]'), finish: q('.vw-finish'),
      map: q('.vw-map canvas'), lift: q('.vw-lift'), liftGrid: q('.vw-lift .grid'), liftT: q('.vw-lift .lt'), liftInd: q('.vw-lift .ind'),
      pad: q('.vw-pad'), rooms: q('.vw-rooms'), tp: q('.vw-tp'), toast: q('.vw-toast'), fade: q('.vw-fade'),
      help: q('.vw-help'), loading: q('.vw-loading'),
      gear: q('[data-k=gear]'), zoom: q('.vw-zoom'), zv: q('.vw-zoom .zv'), mapBtn: q('.vw-mapbtn'), prow: q('.vw-prow span'),
      modes: q('.vw-modes'), soon: q('.vw-modes .soon'), light: q('.vw-light'),
      carChip: q('.vw-carchip'), carOps: q('.vw-carops'), sofaChip: q('.vw-sofachip'), drive: q('.vw-drive'), carView: q('[data-k=carview]'), carExit: q('[data-k=carexit]'), carLights: q('[data-k=carlights]'), carSound: q('[data-k=carsound]'),
      spdo: q('.vw-spdo'), spd: q('.vw-spdo .spd'), lim: q('.vw-spdo .lim'), arc: q('.vw-spdo .arc'),
      steerPad: q('.vw-steer'), knob: q('.vw-steer .knob'), gas: q('.vw-pedals .gas'), brake: q('.vw-pedals .brake'), dhint: q('.vw-dhint'),
      floorsBtn: q('[data-k=floors]'), liftMusic: q('[data-k=liftmusic]'), tandem: q('[data-k=tandem]'), ucard: q('.vw-ucard'), u1: q('.vw-ucard .u1'), u2: q('.vw-ucard .u2'), ureserve: q('[data-k=ureserve]'),
    };
    this._renderLiftGrid(DEFAULT_SEL.b);
    this._applyTexts();
  }

  // The 2D fallback keypad: the stops of one tower's lifts (−1, 1 … N). Rebuilt when the walker's tower changes.
  _renderLiftGrid(bId) {
    if (!this.el || !BUILDINGS[bId] || this._gridB === bId) return;
    this._gridB = bId;
    const g = this.el.liftGrid; g.innerHTML = '';
    for (const f of liftFloors(bId)) { const b = document.createElement('button'); b.dataset.f = f; b.textContent = floorLabel(f); g.appendChild(b); }
  }

  _applyTexts() {
    const e = this.el; if (!e) return;
    this.root.dir = this.dir;
    this.root.lang = this.lang;
    e.reserve.querySelector('.lbl').textContent = this.t('walk.reserve');
    if (this._cgOpen) this._cgRender(this._cgView);
    if (this._icOpen) this._icRender();
    e.exit.querySelector('.lbl').textContent = this.t('walk.exit');
    e.exit.setAttribute('aria-label', this.t('walk.exit'));
    e.helpBtn.title = this.t('walk.help');
    e.prow.textContent = this.t('walk.help');
    e.gear.title = this.t('walk.settings'); e.gear.setAttribute('aria-label', e.gear.title);
    e.mapBtn.title = this.t('walk.map'); e.mapBtn.setAttribute('aria-label', e.mapBtn.title);
    e.zoom.children[0].title = this.t('walk.zoomOut'); e.zoom.children[0].setAttribute('aria-label', e.zoom.children[0].title);
    e.zoom.children[2].title = this.t('walk.zoomIn'); e.zoom.children[2].setAttribute('aria-label', e.zoom.children[2].title);
    e.photo.querySelector('.lbl').textContent = this.t('walk.photo');
    e.photo.setAttribute('aria-label', this.t('walk.photo'));
    e.modeSeg.children[0].textContent = this.t('walk.walk');
    e.modeSeg.children[1].textContent = this.t('walk.360');
    for (const b of e.hud.querySelectorAll('button[data-t]')) { const n = this.t('walk.' + b.dataset.t); b.title = n; b.setAttribute('aria-label', n); b.querySelector('span').textContent = n; }
    e.light.setAttribute('aria-label', this.t('walk.light')); e.timeSeg.setAttribute('aria-label', this.t('walk.light'));
    e.dlabel.textContent = this.t('walk.design');
    e.flabel.textContent = this.t('walk.finish');
    e.liftT.textContent = this.t('walk.lift');
    e.floorsBtn.querySelector('.lbl').textContent = this.t('walk.floors');
    this._liftMusicHud();
    e.ureserve.textContent = this.t('walk.reserveThis');
    e.modes.children[0].textContent = this.t('walk.mode.live');
    e.modes.children[1].textContent = this.t('walk.mode.photo');
    e.modes.setAttribute('aria-label', `${this.t('walk.mode.live')} ⇄ ${this.t('walk.mode.photo')}`);
    e.soon.textContent = this.t('walk.soonApt');
    this._renderModes();
    if (this._cardUnit) this._fillUnitCard(this._cardUnit);
    e.loading.querySelector('.lt').textContent = this.t('walk.loading');
    e.carChip.querySelector('.lbl').textContent = this.t('walk.car.enter');
    e.carExit.querySelector('.lbl').textContent = this.t('walk.car.exit');
    e.carView.querySelector('.lbl').textContent = this.t(this.drive && this.drive.view === 'fp' ? 'walk.car.chase' : 'walk.car.cockpit');
    for (const [b, k] of [[e.carLights, 'walk.car.lights'], [e.carSound, 'walk.car.sound']]) { b.setAttribute('aria-label', this.t(k)); b.title = this.t(k); }
    e.gas.setAttribute('aria-label', this.t('walk.car.gas')); e.gas.title = this.t('walk.car.gas'); e.gas.querySelector('span').textContent = '▲';
    e.brake.setAttribute('aria-label', this.t('walk.car.brake')); e.brake.title = this.t('walk.car.brake'); e.brake.querySelector('span').textContent = 'B · R';
    e.steerPad.setAttribute('aria-label', this.t('walk.car.steer')); e.lim.setAttribute('aria-label', this.t('walk.car.limit'));
    e.dhint.textContent = this.t('walk.car.hint');
    e.help.querySelector('h3').textContent = this.t('walk.help.title');
    e.help.querySelector('[data-k=helpok]').textContent = this.t('walk.help.ok');
    const items = this._isTouch
      ? [['☝', 'walk.help.drag'], ['⇔', 'walk.help.pinch'], ['▲', 'walk.help.pad'], ['⤢', 'walk.help.dbltap'], ['◉', 'walk.help.click'], ['🚗', 'walk.car.tapCar'], ['360', 'walk.help.360']]
      : [['☝', 'walk.help.drag'], ['W', 'walk.help.keys'], ['⤢', 'walk.help.dblclick'], ['◉', 'walk.help.click'], ['🚗', 'walk.car.tapCar'], ['360', 'walk.help.360']];
    if (!PROJECT.features || PROJECT.features.drive === false) items.splice(items.findIndex(i => i[1] === 'walk.car.tapCar'), 1);   // no cars to drive
    e.help.querySelector('ul').innerHTML = '';
    for (const [ic, k] of items) { const li = document.createElement('li'); const i = document.createElement('i'); i.textContent = ic; if (ic === '360') i.style.fontSize = '10px'; const s = document.createElement('span'); s.textContent = this.t(k); li.append(i, s); e.help.querySelector('ul').appendChild(li); }
    this._renderTeleports(); this._renderRooms(); this._renderStyles(); this._renderFinish(); this._renderTime(); this._updateTitle(); this._applyModeSafe();
  }
  _applyModeSafe() { if (this.el) this.el.modeSeg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === this.mode)); }
  /** Call after the site language changes. */
  refreshTexts() { this._applyTexts(); this._updateHud(true); if (this._home) this._home.refreshTexts(); }

  // Title line: the apartment while you are in it (or before the commons exist); otherwise where you are now —
  // "Будинок 4 · Паркінг −1", "Будинок 4 · Поверх 1 · Лобі", "Будинок 4 · Поверх 7 · Коридор", "Будинок 4 · Поверх 7 · Ліфт".
  _updateTitle(place = this._titlePlace) {
    if (!this.el) return;
    const u = this.unit;
    this._titlePlace = place || null;
    const txt = place || (u ? ((this.i18n && typeof this.i18n.unitLabel === 'function' && this.i18n.unitLabel(u)) || unitLabel(u)) : '');
    if (this.el.t1.dataset.txt === txt && this.el.t1.childNodes.length) return this._updateReserve();
    this.el.t1.dataset.txt = txt;
    this.el.t1.innerHTML = '';
    const br = document.createElement('span'); br.className = 'brand'; br.textContent = txt ? PROJECT.name + ' · ' : PROJECT.name;
    this.el.t1.append(br, document.createTextNode(txt));
    this._updateReserve();
  }
  _updateReserve() {
    const u = this.unit;
    this.el.reserve.querySelector('.vw-price').textContent = u && u.price ? '· ' + money(u.price) : '';
    this.el.reserve.style.display = u && u.status && u.status !== 'available' ? 'none' : '';
  }
  _styleName(id) {
    const s = (this.styles || FALLBACK_STYLES).find(x => x.id === id) || { id, name: id };
    const n = s.name;
    if (typeof n === 'string') return n;
    const lang = String(this.lang).slice(0, 2);
    return this.t('walk.style.' + id, (n && (n[lang] || n.en)) || id);
  }
  _renderStyles() {
    if (!this.el) return;
    const box = this.el.styles; box.innerHTML = '';
    this._renderFinish();   // an auto finish follows the style
    for (const s of this.styles || offeredList(FALLBACK_STYLES)) {
      const b = document.createElement('button'); b.textContent = this._styleName(s.id); b.dataset.s = s.id;
      b.classList.toggle('on', s.id === this.styleId); b.setAttribute('aria-pressed', String(s.id === this.styleId)); box.appendChild(b);
    }
  }
  // Building finish of the common areas (commons.js COMMON_FINISHES): one chip per finish, the active one lit.
  _renderFinish() {
    if (!this.el || !this.el.finish) return;
    const box = this.el.finish, cur = this._finish(); box.innerHTML = '';
    for (const id of this.finishList) {
      const b = document.createElement('button'); b.dataset.fin = id; b.textContent = this.t('walk.finish.' + id);
      b.classList.toggle('on', id === cur); b.setAttribute('aria-pressed', String(id === cur)); box.appendChild(b);
    }
  }
  _renderTime() { if (this.el) for (const b of this.el.hud.querySelectorAll('button[data-t]')) { const on = b.dataset.t === this.envMode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } }
  // Jump chips. 'balcony' only when the current flat has an outdoor room; 'parking' goes once its build failed twice;
  // 'entrance' / 'outside' need the tower's ground entrance.
  _renderTeleports() {
    if (!this.el) return;
    const box = this.el.tp; box.innerHTML = '';
    const u = this.unit, ent = u ? coresOf(u.building, 1)[0] : null, hasEnt = !u || !!(ent && ent.entrance && ent.entranceNormal);
    const hasOut = !u || !this.apt || !!this.apt.balconyPoint || (this.rooms || []).some(r => OUTDOOR.has(r.kind));
    for (const k of ['outside', 'entrance', 'lobby', 'corridor', 'apartment', 'balcony', 'parking']) {
      if ((k === 'balcony' && !hasOut) || (k === 'parking' && (this._parkFail || 0) >= 2) || ((k === 'entrance' || k === 'outside') && !hasEnt)) continue;
      const b = document.createElement('button'); b.className = 'vw-chip tp'; b.dataset.tp = k; b.textContent = this.t(k === 'outside' ? 'walk.yard' : 'walk.' + k);
      if (k === 'balcony' && this.apt && this.apt.real) {   // the flat's main outdoor space by its own kind: "Тераса" for a terrace
        const bp = this.apt.balconyPoint, r = (this.rooms || []).find(x => bp && x.id === bp.id) || (this.rooms || []).find(x => OUTDOOR.has(x.kind));
        if (r && r.kind === 'terrace') b.textContent = this.t('walk.room.terrace', b.textContent);
      }
      box.appendChild(b);
    }
  }
  _renderRooms() {
    if (!this.el) return;
    const box = this.el.rooms; box.innerHTML = '';
    (this.rooms || []).forEach((r, i) => {
      const b = document.createElement('button'); b.className = 'vw-chip'; b.dataset.room = i;
      b.textContent = r.label; box.appendChild(b);
    });
    this._renderTeleports();   // the Balcony chip follows the flat
  }
  _renderLiftPanel() {
    if (!this.el) return;
    const inf = this.riding ? true : this._carOf(this.player.pos);
    if (!inf) this._liftGridOpen = false;
    this.el.lift.classList.toggle('show', !!inf && !!this._liftGridOpen);
    this.el.floorsBtn.classList.toggle('on', !!this._liftGridOpen);
    this.el.floorsBtn.setAttribute('aria-expanded', String(!!this._liftGridOpen));
    this.root.classList.toggle('incar', !!inf);
    this._renderLiftGrid((inf && inf !== true && inf.bId) || (this._inCarInf && this._inCarInf.bId) || this.bId);
    const here = this.riding ? this._liftFloorNow : this.floor;
    const Q = this._lq, m = this.riding && this._rideLift && this._rideLift.motion;
    const dir = m ? m.dir : (this.riding ? (this._rideTarget > (here ?? 0) ? 1 : -1) : (Q && Q.calls.size ? Q.dir : 0));
    this.el.liftInd.textContent = here == null ? '' : floorLabel(here) + (dir > 0 ? ' ▲' : dir < 0 ? ' ▼' : '');
    for (const b of this.el.liftGrid.children) {
      const f = +b.dataset.f;
      b.classList.toggle('on', !!(Q && Q.calls.has(f)) || (this.riding && !Q && f === this._rideTarget));
      b.classList.toggle('here', !this.riding && f === this.floor);
      b.setAttribute('aria-pressed', String(b.classList.contains('on')));
    }
    if (this.commons && this._shaftShown !== this.commons) {   // landing indicators show where each car stands
      this._shaftShown = this.commons;
      for (const i of this.liftInfos) if (i.lift && i.lift.showFloor && !i.lift.doorsOpen && i !== this._inCarInf && !this.riding) i.lift.showFloor(this._shaftAt(i), 0);
    }
  }

  _updateHud(force) {
    if (!this.el || !this.unit) return;
    if (!this.riding && this.loaded.size > 1) {   // walked into another loaded apartment → it becomes the current one
      const e = this._aptAt(this.player.pos);
      if (e && e.apt !== this.apt) return this._setCurrent(e);
    }
    let place, kind = 'indoor';
    const inf = !this.riding && this._carOf(this.player.pos);
    const room = !this.riding && !inf && !this.drive ? this._currentRoom() : null;
    let fl = this.riding ? this._liftFloorNow ?? this.floor : this.floor;
    const outside = !this.riding && !inf && this._isOutside(this.player.pos);
    if (this.riding || inf) place = this.t('walk.lift');
    else if (outside) { place = this.t('walk.outside'); kind = 'outdoor'; fl = 1; }
    else if (room) { place = room.label; if (OUTDOOR.has(room.kind)) kind = 'outdoor'; }
    else if (this.floor === -1) place = '';                       // the floor name already says "Паркінг −1"
    else if (isGround(this.floor)) place = this.t('walk.lobby');
    else place = this.t('walk.corridor');
    this._placeKind = kind;
    { const osm = kind === 'outdoor' || !!this.drive; if (osm !== this._osmVis) { this._osmVis = osm; this.root.classList.toggle('osm', osm); } }   // V22: © OSM only where the city is around
    { const pk = fl === -1 && !outside && !this.riding;   // V12: «Tandem — sold separately» chip + minimap filter, car park only
      const chg = pk !== this._inPark; if (chg) { this._inPark = pk; this.root.classList.toggle('inpark', pk); }
      { if (pk && this.el.tandem && (chg || force)) { this.el.tandem.querySelector('.lbl').textContent = this.t('walk.tandem'); this.el.tandem.querySelector('b').textContent = String((PARKING.bays || []).filter(b => b.tandem).length); } } }
    this._updateTitle(this._placeTitle(room, inf, outside, fl));
    let fname = this._floorName(fl);
    if (outside) { fname = place; place = ''; }
    if (place === fname) place = '';
    if (this.drive) place = place ? place + ' · ' + this.t('walk.car.driving') : this.t('walk.car.driving');
    const txt = place ? `${fname} · ${place}` : fname;
    if (force || txt !== this._lastPlace) {
      this._lastPlace = txt;
      this.el.t2.innerHTML = '';
      const b = document.createElement('b'); b.textContent = fname;
      this.el.t2.append(b, document.createTextNode(place ? ' · ' + place : ''));
      for (const c of this.el.rooms.children) c.classList.toggle('on', room && this.rooms[+c.dataset.room] === room);
    }
    this._renderModes();
    this._exposureFor(kind, inf, room, force);
    const inCarNow = !!inf || this.riding;
    if (inCarNow !== this._wasInCar || this.riding) { this._wasInCar = inCarNow; this._renderLiftPanel(); }
    if (!this.riding) this._hideFloorsForWalker(false);
  }

  // Per-space exposure (eased in _update): bright cove-lit corridors are pulled down, the lift a touch, the parking
  // lifted, balconies follow the sky (dusk/night skies need more exposure than daylight).
  _exposureFor(kind, inf, room, snap = false) {
    const m = this.envMode;
    let e;
    if (this.riding || inf) e = 0.86;
    else if (kind === 'outdoor') e = m === 'day' ? 0.82 : m === 'dusk' ? 1.0 : 1.12;
    else if (room) e = m === 'day' ? 0.9 : m === 'dusk' ? 0.94 : 0.98;
    else if (this.floor === -1) e = 1.08;
    else if (isGround(this.floor)) e = 0.88;
    else e = 0.8;
    if (snap || this._expT == null) this.renderer.toneMappingExposure = e;   // teleports/arrivals happen behind a fade
    this._expT = e;
  }

  _toast(msg, ms = 1600) {
    const t = this.el.toast; t.textContent = msg; t.classList.add('show');
    clearTimeout(this._toastT); this._toastT = setTimeout(() => t.classList.remove('show'), ms);
  }
  _fade(on) { this.el.fade.style.opacity = on ? '1' : '0'; return new Promise(r => setTimeout(r, 290)); }
  _showLoading(on) { this.el.loading.classList.toggle('hide', !on); if (!on) { this._lastAct = performance.now(); this._setDim(false); } }
  _showHelp(on) { this.el.help.classList.toggle('show', on); if (!on) lsSet('vrc.walk.help', '1'); }

  // ======================= minimap =======================
  // Floor plan of where the walker is: the plate outline of that floor, its hall rects, core (lifts, stairs), the real
  // outlines of the flats and the rooms of the current one; in the car park, the parking slab with the ramps and the
  // four towers above. Zooms onto the flat while inside it. Tag: "Будинок 1 · Поверх 5".
  _drawMap() {
    const cv = this.el.map; if (!cv.offsetParent && cv.offsetWidth === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2), W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H || !this.unit || this.floor == null) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0b0b0b'; ctx.fillRect(0, 0, W, H);
    const u = this.unit, bId = this.bId, P = this.player.pos, fl = this.floor, park = fl === -1;
    if (!BUILDINGS[bId]) return;
    const [plx, plz] = worldToLocal(bId, P.x, P.z);
    const uv = this._unitUV(P), cur = this.loaded.get(u.id), B = cur ? this._aptBox(cur) : { u0: 0, u1: u.width, v0: 0, v1: u.depth };
    const inUnit = !this._mapWide && uv && u.building === bId && fl === u.floor && (B.real ? !!this._aptSpace(cur, uv.u, uv.v) : uv.u > B.u0 - 0.3 && uv.u < B.u1 + 0.3 && uv.v > -0.1 && uv.v < B.v1 + 0.3);
    const uRect = (unit, d = unit.depth) => [[0, 0], [unit.width, 0], [unit.width, d], [0, d]].map(([a, b]) => unitToLocal(unit, a, b));
    const rect = r => [[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1]];
    const toL = pts => pts.map(([x, z]) => worldToLocal(bId, x, z));
    const fp = footprintOf(bId, park ? 1 : fl);
    let bb;
    if (inUnit) { const bv0 = Math.min(0, B.v0 || 0); bb = bboxOf([[B.u0, bv0], [B.u1, bv0], [B.u1, B.v1], [B.u0, B.v1]].map(([a, b]) => unitToLocal(u, a, b))); bb.x0 -= 0.8; bb.x1 += 0.8; bb.z0 -= 0.8; bb.z1 += 0.8; }
    else if (park) { bb = bboxOf(toL(PARKING.poly)); bb.x0 -= 2; bb.x1 += 2; bb.z0 -= 2; bb.z1 += 2; }
    else { bb = bboxOf(fp.length ? fp : rect({ x0: plx - 15, x1: plx + 15, z0: plz - 15, z1: plz + 15 })); bb.x0 -= 2; bb.x1 += 2; bb.z0 -= 2; bb.z1 += 2; }
    const sc = Math.min(W / (bb.x1 - bb.x0), H / (bb.z1 - bb.z0)), ox = W / 2 - (bb.x0 + bb.x1) / 2 * sc, oz = H / 2 - (bb.z0 + bb.z1) / 2 * sc;
    const X = x => ox + x * sc, Z = z => oz + z * sc;
    const poly = (pts, fill, stroke, lw = 1) => { if (!pts || pts.length < 3) return; ctx.beginPath(); pts.forEach(([x, z], i) => i ? ctx.lineTo(X(x), Z(z)) : ctx.moveTo(X(x), Z(z))); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); } };
    if (park) {
      poly(toL(PARKING.poly), '#17140f', 'rgba(201,164,92,.55)', 1);
      // (V6-parking) the level as on the working drawing: ramps, places, walls and columns
      for (const r of RAMPS) poly(toL(r.poly || rect(r)), '#2b261d', 'rgba(201,164,92,.3)', 0.6);
      if (PARKING.bays) {
        ctx.lineWidth = 0.5;
        // V12: tandem places (sold separately) amber; with the «Tandem» chip on, only they and the places blocking them stand out
        const tOn = !!this._tandemOn, byId = tOn ? new Map(PARKING.bays.map(b => [b.id, b])) : null;
        for (const b of PARKING.bays) poly(toL(b.poly), b.tandem ? (tOn ? 'rgba(217,144,43,.95)' : 'rgba(217,144,43,.5)') : tOn ? (b.blocks ? 'rgba(201,164,92,.18)' : 'rgba(201,164,92,.03)')
          : b.accessible ? 'rgba(70,120,200,.35)' : b.ev ? 'rgba(60,150,100,.22)' : 'rgba(201,164,92,.07)', tOn && !b.tandem && !b.blocks ? 'rgba(230,220,200,.1)' : 'rgba(230,220,200,.28)', 0.5);
        if (tOn) { ctx.strokeStyle = '#f0b25a'; ctx.lineWidth = 1.2;   // pair: tandem place → the place in front of it
          for (const b of PARKING.bays) { const f = b.tandem && byId.get(b.blockedBy); if (!f) continue; const [ax, az] = worldToLocal(bId, b.x, b.z), [fx, fz] = worldToLocal(bId, f.x, f.z);
            ctx.beginPath(); ctx.moveTo(X(ax), Z(az)); ctx.lineTo(X(fx), Z(fz)); ctx.stroke(); ctx.beginPath(); ctx.arc(X(fx), Z(fz), 1.4, 0, Math.PI * 2); ctx.fillStyle = '#f0b25a'; ctx.fill(); } }
        ctx.fillStyle = '#6f6452';
        for (const w of PARKING.walls || []) { ctx.beginPath(); for (const ring of [w.poly, ...(w.holes || [])]) { toL(ring).forEach(([x, z], i) => i ? ctx.lineTo(X(x), Z(z)) : ctx.moveTo(X(x), Z(z))); ctx.closePath(); } ctx.fill('evenodd'); }
        for (const c of PARKING.columns || []) if (c.kind === 'red') poly(toL(c.poly), '#8a7a5c');
      }
      for (const id of B_IDS) {   // the towers above, with their lift cores
        poly(footprintOf(id, 1).map(([x, z]) => worldToLocal(bId, ...localToWorldXZ(id, x, z))), id === bId ? 'rgba(201,164,92,.10)' : null, 'rgba(201,164,92,.25)', 0.6);
        const c = coresOf(id, 1)[0];
        for (const L of (c && c.lifts) || []) poly(rect(L).map(([x, z]) => worldToLocal(bId, ...localToWorldXZ(id, x, z))), '#3a3225', 'rgba(230,201,135,.6)', 0.6);
      }
    } else {
      poly(fp, '#17140f', 'rgba(201,164,92,.55)', 1);
      for (const b of blocksOn(bId, fl)) poly(b.poly && b.poly.length >= 3 ? b.poly : rect(b), '#1d1b17', 'rgba(201,164,92,.18)');
      // other flats by their real outline; loaded ones tinted
      for (const x of unitsOn(bId, fl)) poly(x.poly && x.poly.length >= 3 ? x.poly : uRect(x), x.id === u.id ? 'rgba(201,164,92,.28)' : this.loaded.has(x.id) ? 'rgba(201,164,92,.12)' : null, 'rgba(201,164,92,.22)', 0.6);
      for (const c of corridorsOf(bId, fl)) poly(rect(c), '#2b261d');
      const core = coresOf(bId, fl)[0];
      if (core) {
        for (const S of core.stairs || []) poly(rect(S), '#26231e', 'rgba(201,164,92,.3)', 0.6);
        for (const L of core.lifts || []) poly(rect(L), '#3a3225', 'rgba(230,201,135,.6)', 0.6);
        if (isGround(fl) && core.entrance) { ctx.beginPath(); ctx.arc(X(core.entrance[0]), Z(core.entrance[1]), 2.2, 0, Math.PI * 2); ctx.fillStyle = 'rgba(230,201,135,.9)'; ctx.fill(); }
      }
      // rooms of the current flat (apartment.js / fallback volume), drawn in its fitted box
      if (u.building === bId && fl === u.floor && this.rooms) {
        const now = this._currentRoom();
        for (const r of this.rooms) {
          if (!r.poly) continue;
          poly(r.poly.map(([a, b]) => unitToLocal(u, a, b)), r === now ? 'rgba(201,164,92,.32)' : OUTDOOR.has(r.kind) ? 'rgba(120,140,110,.18)' : 'rgba(243,234,215,.06)', 'rgba(230,201,135,.75)', inUnit ? 1 : 0.6);
          if (inUnit && sc > 9) {
            const [cx, cz] = unitToLocal(u, r.center[0], r.center[1]);
            ctx.fillStyle = 'rgba(243,234,215,.8)'; ctx.font = `${Math.max(8, Math.min(10, sc * 0.55))}px Manrope,Heebo,sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(r.label.slice(0, 12), X(cx), Z(cz));
          }
        }
      }
    }
    // player: view wedge + dot
    const yawL = this.player.yaw - BUILDINGS[bId].rotY, dx = -Math.sin(yawL), dz = -Math.cos(yawL);
    const R = inUnit ? 26 : 16, half = 0.55;
    const g = ctx.createRadialGradient(X(plx), Z(plz), 0, X(plx), Z(plz), R);
    g.addColorStop(0, 'rgba(230,201,135,.55)'); g.addColorStop(1, 'rgba(230,201,135,0)');
    ctx.beginPath(); ctx.moveTo(X(plx), Z(plz));
    const a0 = Math.atan2(dz, dx); ctx.arc(X(plx), Z(plz), R, a0 - half, a0 + half); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); ctx.arc(X(plx), Z(plz), 3.4, 0, Math.PI * 2); ctx.fillStyle = '#e6c987'; ctx.fill(); ctx.strokeStyle = '#111'; ctx.lineWidth = 1; ctx.stroke();
    // tag: building number + floor ("Будинок 1 · Поверх 5"; a narrow phone map gets "1 · 5")
    const rtl = this.dir === 'rtl', tag = W < 130 ? `${BUILDINGS[bId].no} · ${floorLabel(fl)}` : `${this._bName(bId)} · ${this._floorName(fl)}`;
    ctx.font = '600 9.5px Manrope,Heebo,sans-serif'; ctx.textBaseline = 'top'; ctx.textAlign = rtl ? 'right' : 'left';
    const tw = ctx.measureText(tag).width;
    ctx.fillStyle = 'rgba(11,11,11,.72)'; ctx.fillRect(rtl ? W - tw - 10 : 2, 2, tw + 8, 14);
    ctx.fillStyle = 'rgba(230,201,135,.95)'; ctx.fillText(tag, rtl ? W - 6 : 6, 5);
  }

  // ======================= input =======================
  _bind() {
    const c = this.canvas, e = this.el;
    this._h = {
      down: ev => this._onDown(ev), move: ev => this._onMove(ev), up: ev => this._onUp(ev),
      key: ev => this._onKey(ev, true), keyup: ev => this._onKey(ev, false), blur: () => { this.keys.clear(); this.pad = { u: 0, d: 0, l: 0, r: 0 }; if (this._driveInputReset) this._driveInputReset(); },
      // V25: a touch the system took away (call, notification, gesture) lets go of every pedal
      tcancel: () => { if (this.drive && this._driveInputReset) this._driveInputReset(); },
      vis: () => { this._paused = document.hidden; if (!this._paused) this.clock.getDelta(); if (this._driveInputReset) this._driveInputReset();   // V25: no pedal held over a tab switch
        // V11: the sound engine (engine, tyres, clicks, people) sleeps with the hidden tab; the radios mute themselves (radio.js)
        try { const ac = this._ac; if (ac) { if (document.hidden) { if (ac.state === 'running') { this._acHid = true; ac.suspend(); } } else if (this._acHid) { this._acHid = false; ac.resume(); } } } catch { /* */ } },
      ctx: ev => ev.preventDefault(), wheel: ev => this._onWheel(ev),
      hud: ev => this._onHudClick(ev),
      poke: ev => this._onAnyDown(ev),
      touch: ev => { if (ev.cancelable) ev.preventDefault(); },      // no page scroll / pinch-zoom over the 3D view
      gesture: ev => ev.preventDefault(),                              // iOS Safari page pinch
      orient: () => { if (this._driveInputReset) this._driveInputReset(); setTimeout(() => this._resize(), 120); },
    };
    c.addEventListener('pointerdown', this._h.down);
    c.addEventListener('pointermove', this._h.move);
    c.addEventListener('pointerup', this._h.up);
    c.addEventListener('pointercancel', this._h.up);
    c.addEventListener('contextmenu', this._h.ctx);
    c.addEventListener('wheel', this._h.wheel, { passive: false });
    c.addEventListener('touchstart', this._h.touch, { passive: false });
    c.addEventListener('touchmove', this._h.touch, { passive: false });
    this.root.addEventListener('pointerdown', this._h.poke, true);
    this.root.addEventListener('gesturestart', this._h.gesture);
    this.root.addEventListener('gesturechange', this._h.gesture);
    window.addEventListener('orientationchange', this._h.orient);
    window.addEventListener('keydown', this._h.key);
    window.addEventListener('keyup', this._h.keyup);
    window.addEventListener('blur', this._h.blur);
    window.addEventListener('touchcancel', this._h.tcancel, true); window.addEventListener('pagehide', this._h.blur);
    if (window.screen && screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', this._h.orient);
    this._h.aptLight = ev => this._onAptLight(ev.detail || {});          // V19: a room's light switch
    window.addEventListener('vrc:apt-light', this._h.aptLight);
    document.addEventListener('visibilitychange', this._h.vis);
    e.hud.addEventListener('click', this._h.hud);
    // hold-to-move pad
    for (const b of e.pad.children) {
      const k = b.dataset.p;
      const on = ev => { ev.preventDefault(); try { b.setPointerCapture(ev.pointerId); } catch { /* */ } this.pad[k] = 1; b.classList.add('on'); this.root.classList.add('padon'); this.glide = null; this.touched360 = true; };
      const off = () => { this.pad[k] = 0; b.classList.remove('on'); this.root.classList.toggle('padon', !!(this.pad.u || this.pad.d || this.pad.l || this.pad.r)); };
      b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointercancel', off); b.addEventListener('lostpointercapture', off);
      b.addEventListener('contextmenu', ev => ev.preventDefault());
    }
    // driving: hold-to-press pedals and a drag steering pad (no tilt needed)
    for (const [b, key] of [[e.gas, 'gas'], [e.brake, 'brake']]) {
      const on = ev => { ev.preventDefault(); try { b.setPointerCapture(ev.pointerId); } catch { /* */ } b._pid = ev.pointerId; b._pt = performance.now(); try { b._cap = b.hasPointerCapture(ev.pointerId); } catch { b._cap = false; } if (this.drive) this.drive.pad[key] = 1; b.classList.add('on'); };
      const off = () => { b._pid = null; if (this.drive) this.drive.pad[key] = 0; b.classList.remove('on'); };
      b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointercancel', off); b.addEventListener('lostpointercapture', off);
      b.addEventListener('contextmenu', ev => ev.preventDefault());
    }
    {
      const sp = e.steerPad; let id = null;
      const set = ev => {
        const r = sp.getBoundingClientRect(), k = Math.max(-1, Math.min(1, ((ev.clientX - (r.left + r.width / 2)) / (r.width / 2)) * 1.35));
        if (this.drive) this.drive.pad.steer = -k;
        e.knob.style.transform = `translateX(${(k * (r.width / 2 - 26)).toFixed(1)}px)`; sp.classList.toggle('on', Math.abs(k) > 0.05);
      };
      const end = () => { id = null; if (this.drive) this.drive.pad.steer = 0; e.knob.style.transform = ''; sp.classList.remove('on'); };
      sp.addEventListener('pointerdown', ev => { ev.preventDefault(); id = ev.pointerId; try { sp.setPointerCapture(id); } catch { /* */ } set(ev); });
      sp.addEventListener('pointermove', ev => { if (ev.pointerId === id) set(ev); });
      sp.addEventListener('pointerup', end); sp.addEventListener('pointercancel', end); sp.addEventListener('lostpointercapture', end);
    }
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(this.container);
    // V22: the real height of the top bar (the place title may wrap on a phone) → --vw-toph for the rows below it
    const top = this.el && this.el.hud.querySelector('.vw-top');
    if (top) { this._roTop = new ResizeObserver(() => this._fitTop()); this._roTop.observe(top); this._fitTop(); }
  }
  _fitTop() {
    const top = this.el && this.el.hud.querySelector('.vw-top'); if (!top || !this.root) return;
    const h = Math.round(top.getBoundingClientRect().height);
    if (h > 0 && h !== this._topH) { this._topH = h; this.root.style.setProperty('--vw-toph', h + 'px'); }
  }
  _unbind() {
    const c = this.canvas, h = this._h; if (!h) return;
    c.removeEventListener('pointerdown', h.down); c.removeEventListener('pointermove', h.move); c.removeEventListener('pointerup', h.up);
    c.removeEventListener('pointercancel', h.up); c.removeEventListener('contextmenu', h.ctx); c.removeEventListener('wheel', h.wheel);
    c.removeEventListener('touchstart', h.touch); c.removeEventListener('touchmove', h.touch);
    this.root.removeEventListener('pointerdown', h.poke, true);
    this.root.removeEventListener('gesturestart', h.gesture); this.root.removeEventListener('gesturechange', h.gesture);
    window.removeEventListener('orientationchange', h.orient);
    if (h.aptLight) window.removeEventListener('vrc:apt-light', h.aptLight);
    window.removeEventListener('keydown', h.key); window.removeEventListener('keyup', h.keyup); window.removeEventListener('blur', h.blur);
    window.removeEventListener('touchcancel', h.tcancel, true); window.removeEventListener('pagehide', h.blur);
    if (window.screen && screen.orientation && screen.orientation.removeEventListener) screen.orientation.removeEventListener('change', h.orient);
    document.removeEventListener('visibilitychange', h.vis);
    this.el.hud.removeEventListener('click', h.hud);
    this._ro && this._ro.disconnect(); this._roTop && this._roTop.disconnect();
    clearTimeout(this._toastT); clearTimeout(this._cardT);
  }

  _resize() {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this._dyn ? this._dyn.ratio : Math.min(window.devicePixelRatio || 1, MAX_DPR));
    this.renderer.setSize(w, h, false);
    const a = w / Math.max(1, h);
    this.camera.aspect = a;
    // Portrait: fix the horizontal FOV (≈78°) so a phone sees a real room, not a keyhole.
    // Landscape: the classic 68° vertical FOV, horizontally capped.
    this._baseTanH = a < 1 ? Math.tan(HFOV_PORTRAIT / 2 * D2R) : Math.min(Math.tan(VFOV_LANDSCAPE / 2 * D2R) * a, Math.tan(HFOV_LANDSCAPE_MAX / 2 * D2R));
    this._applyFov();
    this.root.classList.toggle('narrow', w < 720);
    const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    const phone = w < 700 || coarse;
    if (phone !== this._phone) {
      this._phone = phone;
      this.root.classList.toggle('phone', phone);
      if (this._mapOpen == null) this._mapOpen = !phone;
      this._setMapOpen(phone ? this._mapOpen : true);
      if (!phone) { this._setPopover(false); this._setDim(false); }
    }
  }
  /** Horizontal-FOV zoom: _zoomS scales tan(½·hFOV) of the default view; clamped to [30°, 110°] horizontally. */
  _applyFov() {
    const cam = this.camera, a = cam.aspect || 1, base = this._baseTanH;
    const t = Math.min(Math.tan(HFOV_MAX / 2 * D2R), Math.max(Math.tan(HFOV_MIN / 2 * D2R), base * this._zoomS));
    this._zoomS = t / base;
    cam.fov = Math.min(VFOV_CAP, 2 * Math.atan(t / a) * R2D);
    cam.updateProjectionMatrix();
    this._hfov = 2 * Math.atan(Math.tan(cam.fov / 2 * D2R) * a) * R2D;
    if (this.el && this.el.zv) this.el.zv.textContent = Math.round(this._hfov) + '°';
  }
  _zoomBy(f) { if (isFinite(f) && f > 0) { this._zoomS *= f; this._applyFov(); } }
  _zoom(dy) { this._zoomBy(Math.exp(Math.max(-120, Math.min(120, dy)) * 0.0015)); }   // dy > 0 → wider view
  _onWheel(ev) {
    ev.preventDefault();
    this._poke();
    const dy = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
    if (ev.ctrlKey) this._zoomBy(Math.exp(Math.max(-60, Math.min(60, dy)) * 0.01));   // trackpad pinch: pinch-in (dy>0) = see more
    else this._zoom(dy);
  }

  // ---- HUD visibility: popover, minimap toggle, auto-fade ----
  _setPopover(open) {
    this._popOpen = !!open;
    if (!this.el) return;
    this.el.tools.classList.toggle('open', this._popOpen);
    this.el.gear.classList.toggle('on', this._popOpen);
    this.el.gear.setAttribute('aria-expanded', String(this._popOpen));
  }
  _setMapOpen(open) {
    this._mapOpen = !!open;
    this.root.classList.toggle('mapoff', !this._mapOpen);
    this._lastMap = 0;
  }
  _poke() { this._lastAct = performance.now(); if (this._dim && !this._dragging && !this._pinch) this._setDim(false); }
  _setDim(on) { if (on === this._dim) return; this._dim = on; this.root.classList.toggle('dim', on); }
  _onAnyDown(ev) {
    this._resumeLive();
    this._poke();
    if (this._popOpen && !(ev.target.closest && ev.target.closest('.vw-tools,.vw-gear'))) {
      this._setPopover(false);
      if (ev.target === this.canvas) this._suppressTap = ev.timeStamp || performance.now();   // closing tap doesn't also open a door
    }
  }
  _updateDim(now) {
    if (!this._phone || !this.el) return this._setDim(false);
    const blocked = this._popOpen || this.el.help.classList.contains('show') || !this.el.loading.classList.contains('hide');
    if (blocked) return this._setDim(false);
    const P = this.player, since = now - this._lastAct;
    const walking = !!this.glide || this.keys.size > 0 || this.pad.u || this.pad.d || P.vel.lengthSq() > 0.05;
    this._setDim(!!(this._dragging || this._pinch || (walking && since > 1200) || since > IDLE_FADE_MS));
  }

  _onDown(ev) {
    this.canvas.focus({ preventScroll: true });
    this._pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    try { this.canvas.setPointerCapture(ev.pointerId); } catch { /* */ }
    if (this._pointers.size > 1) { this._startPinch(); return; }
    if (this._pinch) return;
    const P = this.player;
    this._drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, sx: ev.clientX, sy: ev.clientY, t: ev.timeStamp || performance.now(), moved: 0,
      yaw: P.yaw, tYaw: P.tYaw, pitch: P.pitch, tPitch: P.tPitch };
    this.touched360 = true;
  }
  // A second finger turns the gesture into a pinch: undo any look-drag the first finger started, forget pending taps.
  _startPinch() {
    const d = this._drag, P = this.player;
    if (d) { P.yaw = d.yaw; P.tYaw = d.tYaw; P.pitch = d.pitch; P.tPitch = d.tPitch; }
    this._drag = null; this._dragging = false; this.canvas.classList.remove('drag');
    this._taps = null;
    const [a, b] = [...this._pointers.values()];
    this._pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), s0: this._zoomS };
    this._setDim(true);
  }
  _onMove(ev) {
    const pt = this._pointers.get(ev.pointerId);
    if (pt) { pt.x = ev.clientX; pt.y = ev.clientY; }
    if (this._pinch) {
      if (pt && this._pointers.size >= 2) {
        const [a, b] = [...this._pointers.values()];
        const dist = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
        this._zoomS = this._pinch.s0 * this._pinch.d0 / dist;   // fingers together → wider view (see more)
        this._applyFov();
      }
      return;
    }
    const d = this._drag;
    if (!d || d.id !== ev.pointerId) { if (ev.pointerType === 'mouse' && !d) this._hover(ev); return; }
    const dx = ev.clientX - d.x, dy = ev.clientY - d.y; d.x = ev.clientX; d.y = ev.clientY;
    d.moved = Math.max(d.moved, Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy));
    if (d.moved > 4) { this._dragging = true; this.canvas.classList.add('drag'); }
    // touch: "grab the view" — a full-width swipe turns by ≈1.4× the visible horizontal FOV
    const k = ev.pointerType === 'touch'
      ? 1.4 * (this._hfov * D2R) / Math.max(320, this.canvas.clientWidth || 390)
      : 0.0041 * Math.min(1.6, this._zoomS);
    const P = this.player;
    if (this.drive) { const L = this.drive.look; L.yaw = Math.max(-2.6, Math.min(2.6, L.yaw + dx * k)); L.pitch = Math.max(-0.5, Math.min(0.4, L.pitch + dy * k * 0.6)); return; }
    P.tYaw += dx * k; P.tPitch = Math.max(-1.35, Math.min(1.35, P.tPitch + dy * k));
  }
  _onUp(ev) {
    this._pointers.delete(ev.pointerId);
    if (this._pinch) {
      if (this._pointers.size === 0) { this._pinch = null; this._poke(); }
      else if (this._pointers.size >= 2) { const [a, b] = [...this._pointers.values()]; this._pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), s0: this._zoomS }; }
      return;
    }
    const d = this._drag; if (!d || d.id !== ev.pointerId) return;
    this._drag = null; this._dragging = false; this.canvas.classList.remove('drag');
    if (ev.type === 'pointercancel') return;
    // event timestamps (not handling time): a long frame between down and up must not turn a tap into a hold
    const tUp = ev.timeStamp || performance.now();
    if (d.moved < 8 && tUp - d.t < 450) this._tap(ev.clientX, ev.clientY, tUp);
  }
  // single tap = use the thing under the pointer; double tap/click = glide there
  _tap(x, y, now = performance.now()) {
    const prev = this._taps;
    if (now - this._suppressTap < 600) { this._taps = null; return; }
    if (prev && now - prev.t < 360 && Math.hypot(x - prev.x, y - prev.y) < 40) {
      this._taps = null;
      this._glideTap(x, y);
      return;
    }
    this._taps = { t: now, x, y };
    if (this.drive) return;
    if (this.riding) {   // riding: only the car's own keys answer (V10-lift: more floors, cancel, alarm)
      const a = this._pickAction(x, y), ty = a && a.action && a.action.type;
      if (ty === 'liftButton' || ty === 'liftDoor' || ty === 'liftAlarm') return this._doAction(a);
      return;
    }
    const a = this._pickAction(x, y);
    if (a) return this._doAction(a);
    const car = this.mode === 'walk' && this._pickCarAt(x, y);
    if (car) this._showCarChip(car);
  }
  // Tap → action under the finger; if the exact point misses, try a small ring around it (finger-sized targets on phones).
  _pickAction(x, y) {
    const ok = a => a && a.hit.distance < 7 ? a : null;
    let a = ok(this._actionOf(this._pickAt(x, y)));
    if (a) return a;
    const rads = this._isTouch || this._phone ? [9, 18] : [6];
    for (const r of rads) for (let i = 0; i < 8; i++) {
      const t = i / 8 * Math.PI * 2;
      a = ok(this._actionOf(this._pickAt(x + Math.cos(t) * r, y + Math.sin(t) * r)));
      if (a) return a;
    }
    return null;
  }
  _hover(ev) {
    const now = performance.now(); if (now - this._lastHover < 90) return; this._lastHover = now;
    const a = this._actionOf(this._pickAt(ev.clientX, ev.clientY));
    this.canvas.classList.toggle('act', !!(a && a.hit.distance < 7));
  }
  _onKey(ev, down) {
    if (this.disposed || this._pano || !this.root.isConnected || this.root.offsetParent === null && getComputedStyle(this.root).position !== 'fixed') return;
    const tgt = ev.target;
    if (tgt && tgt.closest && tgt.closest('input,textarea,select,[contenteditable="true"]')) return;
    const code = ev.code;
    if (down && code === 'Escape' && this.el.help.classList.contains('show')) { this._showHelp(false); return; }
    if (this.drive && this._driveKey(ev, down, code)) return;   // R gear / reset, H horn, E exit (drive.js)
    if (down && !ev.repeat && (code === 'KeyF' || code === 'Enter')) {
      if (this.drive) { ev.preventDefault(); return this._exitCar(); }
      if (this._chipRec) { ev.preventDefault(); return this._enterCar(this._chipRec); }
      if (this._sofaNear && this._sofaUnit) { ev.preventDefault(); return this._sofaToggle(this._sofaUnit); }
    }
    if (down && !ev.repeat && code === 'KeyE' && this._sofaNear && this._sofaUnit && !this.drive) { ev.preventDefault(); return this._sofaToggle(this._sofaUnit); }
    if (down && !ev.repeat && code === 'KeyC' && this.drive) return this._toggleCarView();
    if (down && !ev.repeat && code === 'KeyL' && this.drive) return this._toggleHeadlights();
    if (down && !ev.repeat && code === 'KeyM' && this.drive) return this._toggleCarSound();
    const moveKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space'];
    if (!moveKeys.includes(code)) return;
    if (code === 'Space') { if (!this.drive) return; ev.preventDefault(); }
    if (code.startsWith('Arrow')) ev.preventDefault();
    if (down) { this.keys.add(code); this.touched360 = true; this._poke(); if (this.el.help.classList.contains('show')) this._showHelp(false); }
    else this.keys.delete(code);
  }

  // ======================= outdoor world, cars, driving =======================
  // Outdoor colliders (cars.js buildOutdoorColliders: the four towers' ground-floor outlines with gaps at the
  // entrances, the podium, the neighbours, a walkable ground with holes over the ramps). Needed for walking in the
  // courtyard whether or not driving is enabled; a plain fallback is built when cars.js is missing or throws.
  _initOutdoor() {
    if (this.outdoor) return;
    const C = this.mods.cars;
    try { if (C && C.buildOutdoorColliders) this.outdoor = C.buildOutdoorColliders(); } catch (e) { console.warn('[walk] outdoor colliders unavailable', e); this.outdoor = null; }
    if (!this.outdoor || !this.outdoor.group) this.outdoor = this._fallbackOutdoor();
    this.scene.add(this.outdoor.group);
    this._register(this.outdoor.group, 'outdoor');
  }
  // Ground plane (holes over the ramps) + a thin wall along every edge of each tower's ground-floor outline, open ±1 m
  // at its entrance. Invisible; same names / flags as cars.js ('outdoor-solid', 'outdoor-floor').
  _fallbackOutdoor() {
    const group = new THREE.Group(); group.name = 'walk-fallback-outdoor';
    const mat = new THREE.MeshBasicMaterial({ visible: false });
    const add = (geo, flag) => { const m = new THREE.Mesh(geo, mat); m.userData[flag] = true; m.userData.collider = true; m.name = 'outdoor-' + flag; group.add(m); return m; };
    for (const id of B_IDS) {
      const pts = footprintOf(id, 1), c = coresOf(id, 1)[0], ent = c && c.entrance, rot = BUILDINGS[id].rotY;
      for (let i = 0; i < pts.length; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[(i + 1) % pts.length], L = Math.hypot(bx - ax, bz - az); if (L < 0.05) continue;
        const ux = (bx - ax) / L, uz = (bz - az) / L, spans = [];
        const te = ent ? (ent[0] - ax) * ux + (ent[1] - az) * uz : -9, de = ent ? Math.abs((ent[0] - ax) * uz - (ent[1] - az) * ux) : 9;
        if (de < 0.6 && te > -0.5 && te < L + 0.5) { spans.push([0, te - 1.0], [te + 1.0, L]); } else spans.push([0, L]);
        for (const [t0, t1] of spans) {
          if (t1 - t0 < 0.05) continue;
          const tm = (t0 + t1) / 2, [wx, wz] = localToWorldXZ(id, ax + ux * tm, az + uz * tm);
          const m = add(new THREE.BoxGeometry(t1 - t0, 4, 0.3), 'solid');
          m.position.set(wx, 2, wz); m.rotation.y = Math.atan2(-uz, ux) + rot;
        }
      }
    }
    // ground: ±350 m around the site, cut along x and z at the ramp rects so each ramp leaves a hole
    const X0 = SITE_CENTER[0] - 350, X1 = SITE_CENTER[0] + 350, Z0 = SITE_CENTER[1] - 350, Z1 = SITE_CENTER[1] + 350;
    const xs = [...new Set([X0, X1, ...RAMPS.flatMap(r => [r.x0, r.x1])])].sort((a, b) => a - b), zs = [...new Set([Z0, Z1, ...RAMPS.flatMap(r => [r.z0, r.z1])])].sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < zs.length; j++) {
      const cx = (xs[i] + xs[i + 1]) / 2, cz = (zs[j] + zs[j + 1]) / 2;
      if (RAMPS.some(r => cx > r.x0 && cx < r.x1 && cz > r.z0 && cz < r.z1)) continue;
      const g = new THREE.PlaneGeometry(xs[i + 1] - xs[i], zs[j + 1] - zs[j]); g.rotateX(-Math.PI / 2); g.translate(cx, 0, cz); add(g, 'floor');
    }
    group.updateMatrixWorld(true);
    return { group, _fallback: true, dispose() { group.traverse(o => o.geometry && o.geometry.dispose()); mat.dispose(); } };
  }
  // Every car in the car park and along the nearby kerbs is a record in one fleet (cars.js); the nearest few are
  // detailed models. Tap one → "Enter car" chip → drive it (first-person or chase camera). Optional:
  // PROJECT.features.drive === false, a missing cars.js or any throw here simply leaves the tour without cars.
  _initCars() {
    const C = this.mods.cars;
    if (!PROJECT.features || PROJECT.features.drive === false || !C || !C.createFleet || !C.CarController) { this.fleet = null; return; }
    try {
      this.fleet = C.createFleet({ maxDetailed: this._isTouch ? 2 : 4, detailRadius: 24, maxMid: this._isTouch ? 6 : 10 });
      this.scene.add(this.fleet.group);
      // one headlight spot, present from the start so the light count never changes (no shader recompiles later)
      this.headSpot = new THREE.SpotLight(0xfff1dc, 0, 42, 0.62, 0.6, 1.3); this.headSpot.name = 'walk-car-headlights';
      this.scene.add(this.headSpot, this.headSpot.target);
      Promise.resolve(this.env && this.env.ready).then(() => { if (!this.disposed) this._adoptOutdoorCars(); }).catch(e => console.warn('[walk] cars', e));
    } catch (e) { console.warn('[walk] cars unavailable', e); try { this.fleet && this.fleet.dispose && this.fleet.dispose(); } catch { /* */ } this.fleet = null; }
  }
  _registerCars() { this._unregister('cars'); if (this.fleet) this._register(this.fleet.colliders, 'cars'); }
  // _adoptParking(c): drive.js (bays of the car park → fleet)
  _adoptOutdoorCars() {
    const C = this.mods.cars;
    if (!this.fleet || !this.env || !this.env.group || !C) return;
    const ctx = this.env.modules && this.env.modules.context;
    // the car parks' light poles stop a car (and a walker) too
    if (ctx && Array.isArray(ctx.poles) && !this.outdoorPoles) {
      // (not the ones standing in the drive lane hard by a building or the P deck: they would pinch the lane shut)
      const clear = ([x, z]) => { const o = new THREE.Vector3(x, 1, z), near = this._near(this.solids, o, 6.5).filter(q => !q.userData.floor && !q.userData.carId); for (let k = 0; k < 8; k++) if (this._cast(near, o, new THREE.Vector3(Math.cos(k * Math.PI / 4), 0, Math.sin(k * Math.PI / 4)), 6).length) return false; return true; };
      const boxes = ctx.poles.filter(q => !q[2] && clear(q)).map(([x, z]) => [x - 0.14, x + 0.14, 0, 3, z - 0.14, z + 0.14]);
      if (boxes.length && C.buildOutdoorColliders) { this.outdoorPoles = C.buildOutdoorColliders({ extraOnly: true, extraBoxes: boxes }); this.scene.add(this.outdoorPoles.group); this._register(this.outdoorPoles.group, 'outdoor'); }
    }
    if (ctx && ctx.cars && ctx.cars.list && ctx.cars.instances) {
      const idx = [], list = [];
      ctx.cars.list.forEach((c, i) => { if (!c.deck && Math.abs(c.y) < 0.5) { idx.push(i); list.push(c); } });
      // every candidate leaves the context's instances; the ones that clash (another car, a wall) are not re-added
      if (this.fleet.add(list, 'lots', c => this._spotFree(c)).length) { idx.forEach(i => ctx.cars.instances.setHidden(i, true)); ctx.cars.instances.update(); }
    }
    // the environment's kerbside and moving traffic: luxury far model; nearby kerb cars become drivable
    let traffic = null; const cands = [];
    this.env.group.traverse(o => {
      if (!o.isInstancedMesh || !o.geometry || !o.geometry.attributes.color || !o.material || !o.material.vertexColors) return;
      if (o.frustumCulled === false && o.instanceMatrix.usage === THREE.DynamicDrawUsage) traffic = o; else cands.push(o);
    });
    if (!traffic || !C.carGeometryXForward || !C.carRng || !C.pickCar) { this._registerCars(); return; }
    const old = traffic.geometry, lux = C.carGeometryXForward('sedan');
    const nearPlot = typeof C.nearPlot === 'function' ? C.nearPlot : () => false;
    const kerb = [], rc = C.carRng(777), m = new THREE.Matrix4(), zero = new THREE.Matrix4().makeScale(0, 0, 0), p = new THREE.Vector3();
    for (const o of cands) if (o.geometry === old) {
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m); p.setFromMatrixPosition(m);
        if (Math.hypot(p.x - SITE_CENTER[0], p.z - SITE_CENTER[1]) > 300) continue;
        // the streets framing the site are kept clear (their kerb parking would leave too narrow a lane to drive)
        if (nearPlot(p.x, p.z, 16)) { o.setMatrixAt(i, zero); continue; }
        const e = m.elements, yawX = Math.atan2(-e[2], e[0]);
        kerb.push({ x: p.x, y: 0, z: p.z, yaw: yawX + Math.PI / 2, ...C.pickCar(rc) }); o.setMatrixAt(i, zero);
      }
      o.instanceMatrix.needsUpdate = true; o.geometry = lux;
    }
    traffic.geometry = lux;
    this.fleet.add(kerb, 'kerb', c => this._spotFree(c));
    this._registerCars();
  }
  // _spotFree(c): drive.js
  // ---- where are we?
  // Inside the ground-floor outline of a tower (the lobby level decides what "outside" is).
  _inFootprint(x, z) {
    for (const id of B_IDS) { const [lx, lz] = worldToLocal(id, x, z); if (pointInPoly([lx, lz], footprintOf(id, 1))) return id; }
    return null;
  }
  // (a ground-floor flat's terrace lies outside the tower's outline: standing on it is being in that flat, not "outdoors")
  _isOutside(p = this.player.pos) { return p.y > -0.75 && p.y < 2.5 && !this._inFootprint(p.x, p.z) && !(this.loaded.size && this._aptAt(p)); }
  _nearestBuilding(x, z) {
    let best = B_IDS[0], bd = Infinity;
    for (const id of B_IDS) { const [cx, cz] = buildingCenter(id), d = Math.hypot(x - cx, z - cz); if (d < bd) { bd = d; best = id; } }
    return best;
  }
  // Distance to the nearest car-park ramp (0 on it); world coordinates.
  _rampDist(x, z) { let d = Infinity; for (const r of RAMPS) d = Math.min(d, rectDist(r, x, z)); return d; }
  // Load the commons the walker (or driver) is heading into: the car park at a ramp, a tower's ground floor near its
  // entrance. A ramp may run through a tower (R1 through tower 1), so the order matters: on a ramp → car park; inside
  // a tower at grade → nothing changes; on foot near an entrance → that lobby; close to a ramp → car park.
  _outdoorWatch() {
    const now = performance.now(); if (now - (this._owT || 0) < 300 || this._swapBusy || this.riding || this.busy) return;
    this._owT = now;
    const P = this.player.pos;
    if (P.y < -4.6 || P.y > 1.5) return;
    if (this.commons && this.commons.rooms && this.commons.rooms.inStair && this.commons.rooms.inStair(P)) return;   // V10: on a stair flight the commons stay

    const rd = this._rampDist(P.x, P.z), cur = this.bId || (this.unit && this.unit.building) || this._nearestBuilding(P.x, P.z);
    let want = null;
    if (rd < 0.5 && (P.y < -0.3 || this.drive)) want = [cur, -1];
    else if (P.y > -0.6 && !this.drive) {
      if (this._inFootprint(P.x, P.z)) return;                 // in a lobby: its commons are loaded already
      let bd = 7;
      for (const id of B_IDS) {
        const c = coresOf(id, 1)[0]; if (!c || !c.entrance) continue;
        const [x, z] = localToWorldXZ(id, c.entrance[0], c.entrance[1]), d = Math.hypot(P.x - x, P.z - z);
        if (d < bd) { bd = d; want = [id, 1]; }
      }
      // keep the lobby that is loaded while its entrance is still close (no flip-flop between a lobby and the car park)
      if (!want && this.commons && isGround(this.commons.floor)) {
        const c = coresOf(this.commons.bId, 1)[0];
        if (c && c.entrance) { const [x, z] = localToWorldXZ(this.commons.bId, c.entrance[0], c.entrance[1]); if (Math.hypot(P.x - x, P.z - z) < 11) return; }
      }
      if (!want && rd < 6) want = [cur, -1];
    } else if (rd < 16) want = [cur, -1];
    if (!want || (this.floor === want[1] && (want[1] === -1 || this.bId === want[0]))) return;
    this._swapBusy = true;
    this._setFloor(want[0], want[1]).catch(e => console.warn('[walk] floor swap', e)).finally(() => { this._swapBusy = false; });
  }
  // ---- V10-doors: every common-area / car-park door opens; the rooms behind them are built lazily by the commons
  // (result.rooms = commons-rooms.js RoomSet) and registered here; stair-landing doors take the visitor to that floor.
  _roomsAttach(c) {
    const rs = c && c.rooms; if (!rs || typeof rs.attach !== 'function') return;
    rs.attach({
      add: g => { this._unregisterTree(g); this._register(g, 'commons'); },
      remove: g => this._unregisterTree(g),
      goTo: (bId, floor, from) => this._stairGo(bId, floor, from),
    });
    try { rs.tick(this.player.pos); } catch (e) { console.warn('[walk] rooms', e); }
  }
  _roomsTick() {
    const rs = this.commons && this.commons.rooms; if (!rs || typeof rs.tick !== 'function') return;
    const now = performance.now(); if (now - (this._roomsT || 0) < 200) return; this._roomsT = now;
    try { rs.tick(this.player.pos); } catch (e) { if (!this._roomsErr) { this._roomsErr = true; console.warn('[walk] rooms', e); } }
  }
  _unregisterTree(g) {
    const inG = o => { for (; o; o = o.parent) if (o === g) return true; return false; }, keep = e => !inG(e.o);
    this.solids = this.solids.filter(keep); this.floors = this.floors.filter(keep); this.actions = this.actions.filter(keep);
  }
  async _stairGo(bId, floor, from) {
    if (this._stairBusy || this.riding || this.drive || !BUILDINGS[bId]) return;
    this._stairBusy = true;
    try {
      await this._fade(true);
      const out = floor === 'outside';
      await this._setFloor(bId, out ? 1 : floor);
      if (this.disposed) return;
      if (out) { this._initOutdoor(); const s = this._outdoorSpot(bId, 'outside'); if (s) this._place(s.pos, s.yaw, s.pitch || 0); }
      else {
        const c = this.commons, rs = c && c.rooms, a = rs && rs.arrival ? rs.arrival({ tower: (from && from.tower) || bId, from: from && from.from }) : null;
        if (a && a.world) this._place(new THREE.Vector3(a.world[0], a.world[1], a.world[2]), a.yaw, 0);
        else { const sp = c.spawn, [x, z] = localToWorldXZ(bId, sp.x, sp.z); this._place(new THREE.Vector3(x, floorY(bId, floor), z), (sp.yaw || 0) + BUILDINGS[bId].rotY, 0); }
      }
      this._updateHud(true);
    } catch (e) { console.warn('[walk] stairs', e); }
    finally { try { await this._fade(false); } catch { /* fade is cosmetic */ } this._stairBusy = false; }
  }

  // Automatic sliding doors of the lobbies. From inside they open on approach (and stay unlocked for a moment after you
  // step out); from the forecourt they are locked until the video intercom beside them releases them.
  _autoDoors(dt) {
    const c = this.commons; if (!c || !c.autoDoors || !c.autoDoors.length) return;
    const P = this.player.pos, now = performance.now(), level = Math.abs(P.y - floorY(c.bId, 1)) < 2;
    const inside = level && this._inFootprint(P.x, P.z) === c.bId;
    for (const d of c.autoDoors) {
      const [x, z] = localToWorldXZ(c.bId, d.x, d.z), dist = level ? Math.hypot(P.x - x, P.z - z) : 99;
      const key = c.bId + ':' + d.stair, rel = this._entryOpen && this._entryOpen[key], age = rel ? now - rel : Infinity;
      if (inside && dist < 3.4) d.grace = now;
      if (rel && age > ENTRY_UNLOCK_MS) { delete this._entryOpen[key]; const rec = (c.intercoms || []).find(i => i.stair === d.stair); if (rec) rec.setOpen(false); }
      const free = d.stair == null || inside || age < ENTRY_UNLOCK_MS || now - (d.grace || -1e9) < ENTRY_GRACE_MS;
      // open: someone allowed is near, the intercom has just released it, or somebody stands in the open doorway
      const t = (free && dist < 3.4) || age < ENTRY_HOLD_MS || (dist < 1.3 && d.open > 0.5) ? 1 : 0;
      if (!free && dist < 2.3 && !this.drive && !this._icOpen && this.el && now - (this._lockHintT || 0) > 7000) { this._lockHintT = now; this._toast(this.t('walk.ic.locked'), 2600); }
      if (d.blocker) d.blocker.userData.solid = d.open < 0.6;
      const prev = d.open; d.open += (t - d.open) * damp(4.5, dt);
      if (Math.abs(prev - d.open) < 1e-4) continue;
      for (const g of d.leaves) { g.position.x = g.userData.baseX + g.userData.dir * d.open * d.travel; g.updateMatrixWorld(true); }
    }
  }

  // ---- picking a car
  _pickCarAt(clientX, clientY) {
    if (!this.fleet || this.drive || this.riding) return null;
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster(); ray.setFromCamera(ndc, this.camera);
    const hit = this.fleet.raycast(ray.ray, 16);
    if (!hit) return null;
    // a wall between us and the car wins
    const solids = this._near(this.solids, ray.ray.origin, 16).filter(o => !o.userData.carId && !o.userData.floor);
    const wall = this._cast(solids, ray.ray.origin, ray.ray.direction, hit.distance).find(h => !h.object.userData.floor);
    return wall && wall.distance < hit.distance - 0.3 ? null : hit.rec;
  }
  _hideCarChip() { const r = this._chipRec; this._chipRec = null; this._chipNear = false; if (this.el) { this.el.carChip.classList.remove('show'); this.el.carOps && this.el.carOps.classList.remove('show'); } if (r && this._carOpsReset) this._carOpsReset(r); }
  _carChipWatch() {
    const now = performance.now(); if (now - (this._ccT || 0) < 250) return; this._ccT = now;
    if (!this.fleet || this.drive || this.mode !== 'walk') return;
    const n = this.fleet.nearest(this.player.pos, 1.5, [-Math.sin(this.player.yaw), -Math.cos(this.player.yaw)]);   // the car the visitor faces
    if (n) { this._chipNear = true; if (this._chipRec !== n.rec) this._showCarChip(n.rec, 0); }
    else if (this._chipNear) { this._chipNear = false; this._hideCarChip(); }
  }

  // ---- entering / leaving a car, the vehicle's physics world, the per-frame driving update, the driving HUD and the
  // engine / horn sounds are in drive.js (driveMixin): _showCarChip, _enterCar, _exitCar, _toggleHeadlights, _lightsOn,
  // _toggleCarSound, _toggleCarView, _groundAt, _carBlocked, _driveArea, _driveWorld, _driveUpdate, _renderDriveHud,
  // _engineStart / _engineUpdate / _engineStop, _thud, plus gears, reset, horn, tilt steering, ramp barriers, traffic.

  // Underground (away from the ramp) nothing above grade is visible: skip drawing the exterior and the city.
  _cullWorld() {
    const now = performance.now(); if (now - (this._cwT || 0) < 250) return; this._cwT = now;
    const c = this.camera.position;
    const under = c.y < -0.6 && this._rampDist(c.x, c.z) > 22;
    if (under === !!this._culled) return;
    this._culled = under;
    if (under) {
      this._cullList = [];
      const skip = o => { let l = false; o.traverse(q => { if (q.isLight) l = true; }); return l; };
      for (const root of [this.env && this.env.group, this.complex && this.complex.group]) if (root) for (const o of root.children) if (o.visible && !o.isLight && !skip(o)) { o.visible = false; this._cullList.push(o); }
      this._cullMode = this.envMode;
    } else {
      for (const o of this._cullList || []) o.visible = true;
      this._cullList = [];
      if (this._cullMode && this._cullMode !== this.envMode && this.env) try { this.env.setMode(this.envMode); } catch { /* */ }
    }
  }

  _onHudClick(ev) {
    if (this._phone && ev.target.closest('.vw-map')) return this._setMapOpen(false);
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.cg) return this._cgAction(b.dataset.cg, b);
    if (b.dataset.ic) return this._icAction(b.dataset.ic, b);
    const k = b.dataset.k;
    if (k === 'gear') return this._setPopover(!this._popOpen);
    if (k === 'flabel') return;
    if (b.dataset.fin) return this.setFinish(b.dataset.fin);
    if (k === 'map') return this._setMapOpen(true);
    if (b.dataset.z) return this._zoomBy(+b.dataset.z > 0 ? 1 / 1.2 : 1.2);
    if (k === 'reserve') return this.opts.onReserve && this.opts.onReserve(this.unit && this.unit.id);
    if (k === 'ureserve') { const id = this._cardUnit ? this._cardUnit.id : this.unit && this.unit.id; this._hideUnitCard(); return this.opts.onReserve && this.opts.onReserve(id); }
    if (k === 'tandem') { this._tandemOn = !this._tandemOn; b.setAttribute('aria-pressed', String(this._tandemOn)); if (this._tandemOn && this._phone && !this._mapOpen) this._setMapOpen(true); return this._drawMap(); }
    if (k === 'floors') { this._liftGridOpen = !this._liftGridOpen; return this._renderLiftPanel(); }
    if (k === 'carenter') return this._enterCar(this._chipRec);
    if (k === 'cardoor' || k === 'carhorn' || k === 'carflash') return this._carOp && this._carOp(k);   // V19: a parked car's door, horn, lights
    if (k === 'sofabed') return this._sofaUnit && this._sofaToggle(this._sofaUnit);
    if (k === 'carexit') return this._exitCar();
    if (k === 'carview') return this._toggleCarView();
    if (k === 'carlights') return this._toggleHeadlights();
    if (k === 'carsound') return this._toggleCarSound();
    if (k === 'exit') { if (this.drive) { this._carSoundsStop(); this._radioStop(); } return this.opts.onExit && this.opts.onExit(); }
    if (k === 'help') { this._setPopover(false); return this._showHelp(true); }
    if (k === 'photo') return this.takePhoto();
    if (k === 'helpok') return this._showHelp(false);
    if (k === 'dlabel') return this.el.tools.classList.toggle('col');
    if (b.dataset.vm) return b.dataset.vm === 'real' ? (this._pano ? undefined : this._openPano()) : this._closePano();
    if (b.dataset.m) return this.setMode(b.dataset.m);
    if (b.dataset.t) return this.setTimeMode(b.dataset.t);
    if (b.dataset.s) { this.el.tools.classList.add('col'); return this.setStyle(b.dataset.s); }
    if (b.dataset.tp) return this._goto(b.dataset.tp);
    if (b.dataset.room != null) { const r = this.rooms[+b.dataset.room]; if (r) return this._goto({ room: r }); }
    if (k === 'liftmusic') return this._liftMusicToggle();
    if (b.dataset.f != null && b.parentElement === this.el.liftGrid) { const inf = this.riding ? this._inCarInf : this._carOf(this.player.pos); if (inf) this._pressKey(inf, +b.dataset.f); }   // _pressKey ignores stops this tower does not have
  }
}
Object.assign(Walkthrough.prototype, driveMixin, gameMixin);
