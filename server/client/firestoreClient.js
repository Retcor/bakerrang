import Firestore from '@google-cloud/firestore'
import { resolveFirestoreProject } from '../config/firestoreConfig.js'

const projectId = resolveFirestoreProject()
export const db = new Firestore({
  projectId
})

console.log(`Firestore project: ${projectId}`)

// Sentinel factory for atomic field ops (e.g. FieldValue.increment(1)).
export const FieldValue = Firestore.FieldValue

let accessDb = db
export const _setAccessDb = (database) => { accessDb = database || db }

export const userCanAccess = async (userId, recordId, collection) => {
  const query = accessDb
    .collection(collection)
    .where('userId', '==', userId)
    .where('id', '==', recordId)
  const snapshot = await query.get()

  return snapshot.size > 0
}
