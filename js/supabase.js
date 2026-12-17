import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://dmzigxavrfaluguabyrw.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_YytTTAFrMnlxdma3z9o3wQ_LFYmq6Ii";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
