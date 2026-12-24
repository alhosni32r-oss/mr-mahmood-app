import * as F from 'firebase/firestore';
import * as A from 'firebase/auth';
export * from 'firebase/app';
export * from 'firebase/auth';
export * from 'firebase/firestore';
export function getAuth(app){ const a=A.getAuth(app); try{ A.connectAuthEmulator(a,'http://127.0.0.1:9099',{disableWarnings:true}); }catch(e){} return a; }
// TEST-ONLY: emulator has no named databases, so the id 'me-central1' is dropped and the default DB is used.
const done=new WeakSet();
function wire(db){ if(!done.has(db)){ done.add(db); try{ F.connectFirestoreEmulator(db,'127.0.0.1',8085);}catch(e){} } return db; }
export function initializeFirestore(app,settings,_id){ return wire(F.initializeFirestore(app,settings)); }
export function getFirestore(app,_id){ return wire(F.getFirestore(app)); }
