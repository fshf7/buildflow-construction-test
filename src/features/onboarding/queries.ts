import "server-only";

import { createClient } from "@/lib/supabase/server";

import type { OnboardingCounts } from "./checklist";

/** Счётчики для чек-листа запуска (только количества; считает БД — администратор не видит данные объектов). */
export async function getOnboardingCounts(orgId: string): Promise<OnboardingCounts> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("onboarding_status", { p_org: orgId });
  if (error) throw new Error(error.message);
  return data as unknown as OnboardingCounts;
}
