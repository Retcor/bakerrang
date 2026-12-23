// Stored read-aloud recordings of shared stories, one document per page. The
// database is passed in so that story and voice deletion can use their own.
export const RECORDINGS = 'story_recordings'
const STORIES = 'storybooks'
const SHARE_FIELDS = ['shareId', 'shareReadAloud', 'shareVoiceId']

export const recordingId = (storyId, page) => `${storyId}_${page}`

export const shareFields = (story) => Object.fromEntries(
  SHARE_FIELDS.filter((key) => story?.[key] !== undefined).map((key) => [key, story[key]]))

const deleteRecordings = async (database, userId, field, value) => {
  const snapshot = await database.collection(RECORDINGS).where('userId', '==', userId).where(field, '==', value).get()
  await Promise.all(snapshot.docs.map((document) => database.collection(RECORDINGS).doc(document.id).delete()))
}

export const deleteStoryRecordings = (database, userId, storyId) => deleteRecordings(database, userId, 'storyId', storyId)

// A deleted voice must stop being heard: read aloud goes off first, then the audio goes.
export const forgetVoiceRecordings = async (database, userId, voiceId) => {
  const stories = await database.collection(STORIES).where('userId', '==', userId).where('shareVoiceId', '==', voiceId).get()
  for (const document of stories.docs) {
    const ref = database.collection(STORIES).doc(document.id)
    await database.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref)
      // A merge would recreate a story deleted in the meantime.
      if (!snapshot.exists || snapshot.data().shareVoiceId !== voiceId) return
      transaction.set(ref, { shareReadAloud: false }, { merge: true })
    })
  }
  await deleteRecordings(database, userId, 'voiceId', voiceId)
}
