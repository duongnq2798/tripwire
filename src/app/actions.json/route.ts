/** Tells Blink clients which site URLs are Actions: /check maps to the read-only Tripwire Action. */
import { ACTION_PATH, actionJson, actionOptions } from "@/lib/actions";

export function GET() {
  return actionJson(
    {
      rules: [
        { pathPattern: "/check", apiPath: ACTION_PATH },
        { pathPattern: "/api/actions/**", apiPath: "/api/actions/**" },
      ],
    },
    200,
    "public, max-age=3600",
  );
}

export const OPTIONS = actionOptions;
