import "dotenv/config";
import { z } from "zod";

const googleEnvironmentSchema = z.object({
  GOOGLE_CLIENT_ID: z.string().trim().min(1),
});

export function getGoogleClientId(): string | null {
  const result = googleEnvironmentSchema.safeParse(process.env);
  return result.success ? result.data.GOOGLE_CLIENT_ID : null;
}
