import { reactive } from 'vue'
import { supabase } from './supabase'
import { closeDb } from './db'

export const auth = reactive({
  status: 'loading',
  userId: null,
  email: '',
  connection: 'unknown',
  error: ''
})

function applySession(session) {
  const user = session?.user
  if (!user?.id) {
    if (auth.userId) closeDb()
    auth.userId = null
    auth.email = ''
    auth.status = 'signed-out'
    return
  }

  if (auth.userId && auth.userId !== user.id) closeDb()
  auth.userId = user.id
  auth.email = user.email || ''
  auth.status = 'authenticated'
  auth.connection = navigator.onLine ? 'online' : 'offline'
  auth.error = ''
}

export async function initAuth() {
  if (!supabase) {
    auth.status = 'unconfigured'
    return
  }

  let authEventVersion = 0
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION') return
    authEventVersion += 1
    if (event === 'SIGNED_OUT' || event === 'USER_DELETED') applySession(null)
    else if (session) applySession(session)
  })

  const versionBeforeRead = authEventVersion
  try {
    const { data, error } = await supabase.auth.getSession()
    if (authEventVersion === versionBeforeRead) {
      if (error) throw error
      if (data.session && navigator.onLine) {
        const { data: verified, error: verificationError } = await supabase.auth.getUser(data.session.access_token)
        if (verificationError) throw verificationError
        if (verified.user?.id !== data.session.user.id) throw new Error('Session account validation failed.')
        applySession({ ...data.session, user: verified.user })
      } else {
        // Offline access is limited to the account named by Supabase's persisted
        // session. Cloud writes still require the server to accept that session.
        applySession(data.session)
      }
    }
  } catch (error) {
    // Never grant access from a separately cached user ID. The Supabase SDK's
    // persisted session is the only source used to select a local account DB.
    if (authEventVersion === versionBeforeRead) {
      auth.userId = null
      auth.email = ''
      auth.status = 'signed-out'
      auth.error = 'Sesi tidak dapat divalidasi. Sambungkan internet lalu masuk kembali.'
    }
    throw error
  }
}
