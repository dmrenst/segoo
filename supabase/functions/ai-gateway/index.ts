import { createClient } from 'npm:@supabase/supabase-js@2'
import { createAiGatewayHandler } from '../_shared/ai-gateway-handler.js'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  throw new Error('AI gateway server configuration is unavailable.')
}

const authClient = createClient(supabaseUrl, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false }
})
const adminClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
})

const handle = createAiGatewayHandler({
  async authenticate(accessToken) {
    const { data, error } = await authClient.auth.getUser(accessToken)
    if (error || !data.user?.id) return null
    return { id: data.user.id }
  },
  async loadAccess(userId) {
    const { data, error } = await adminClient
      .from('ai_access_preferences')
      .select('allowed_modules,memory_access_enabled')
      .eq('user_id', userId)
      .maybeSingle()
    if (error) throw error
    if (!data) return { allowedModules: [], memoryAccessEnabled: false }
    return {
      allowedModules: data.allowed_modules,
      memoryAccessEnabled: data.memory_access_enabled
    }
  },
  async consumeRateLimit(userId, limit, windowSeconds) {
    const { data, error } = await adminClient.rpc('consume_ai_request_limit', {
      p_user_id: userId,
      p_limit: limit,
      p_window_seconds: windowSeconds
    })
    if (error || typeof data !== 'boolean') throw error || new Error('Invalid rate limiter response.')
    return data
  }
})

Deno.serve(handle)
