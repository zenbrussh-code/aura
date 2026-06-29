import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

export const supabase = createClient(url, anonKey);

export interface IslandRow {
  wallet: string;
  name: string;
  coins: number;
  owned: Record<string, number>;
  prestige: number;
  total_earned: number;
  updated_at?: string;
}
