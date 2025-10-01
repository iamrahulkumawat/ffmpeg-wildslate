import { createClient } from '@supabase/supabase-js'

export const supabaseUrl = "https://mqdlmtalqidnhmcaoawn.supabase.co";
const supabaseKey =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1xZGxtdGFscWlkbmhtY2FvYXduIiwicm9sZSI6ImFub24iLCJpYXQiOjE3MzQ4MTIxNzAsImV4cCI6MjA1MDM4ODE3MH0.ZJYlqrmJafCmEdQSA-sOUS_3SIhxK8nEg4uiAy6cqE0";

export const supabaseClient = createClient(supabaseUrl, supabaseKey, {
  db: {
    schema: "public",
  },
  auth: {
    persistSession: true,
  },
});
