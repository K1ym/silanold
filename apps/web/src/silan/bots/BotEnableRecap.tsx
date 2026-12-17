import type { SilanBotProjectRole } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";

/** A short plain-language recap of what a Bot may do, shown right before it is enabled. */
export function BotEnableRecap({
  name,
  role,
  spaceTitles,
  temporary,
}: {
  readonly name: string;
  readonly role: SilanBotProjectRole;
  readonly spaceTitles: ReadonlyArray<string>;
  readonly temporary: boolean;
}) {
  const gt = useGT();
  const reach =
    role === "reviewer"
      ? gt("It can read files and reply, but never changes them.")
      : role === "lead"
        ? gt(
            "It can change files on a separate copy you review, and hand parts of a task to other Bots.",
          )
        : gt("It can change files on a separate copy you review before anything is kept.");
  const where =
    spaceTitles.length === 0
      ? gt("It is not in any space yet; you can call it with @ in any topic.")
      : gt("It works in {spaces}.", { spaces: spaceTitles.join(", ") });
  const stay = temporary
    ? gt("It leaves once its task is done.")
    : gt("It stays until you archive it.");

  return (
    <div
      data-testid="bot-enable-recap"
      className="space-y-1 rounded-lg bg-silan-mist px-3.5 py-2.5 text-xs leading-5 text-muted-foreground"
    >
      <p className="font-medium text-foreground">
        {gt("Before you enable {name}", { name: name.trim() || gt("this Bot") })}
      </p>
      <p>
        {reach} {where} {stay}
      </p>
      <p>
        {gt(
          "Each task it runs uses your own model or coding tool account and appears under Settings → Usage.",
        )}
      </p>
    </div>
  );
}
