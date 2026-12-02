import type { ReactNode } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import home from "./home.module.css";

// A story section's opening: an optional eyebrow, the headline and at most
// one short lead, revealed together as they scroll in. It is the section's
// only block of text; a visual always follows it (see DESIGN.md).
export function SectionHeader({
  align = "center",
  eyebrow,
  id,
  lead,
  small = false,
  title,
}: {
  align?: "center" | "start";
  eyebrow?: string;
  id: string;
  lead?: ReactNode;
  small?: boolean;
  title: ReactNode;
}) {
  const headline = (
    <h2 id={id} className={`${home.headline} ${small ? home.headlineSmall : ""}`}>
      {title}
    </h2>
  );

  return (
    <ScrollReveal className={align === "center" ? home.center : undefined} distance={16}>
      {eyebrow ? <p className={home.eyebrow}>{eyebrow}</p> : null}
      {headline}
      {lead ? <p className={home.lead}>{lead}</p> : null}
    </ScrollReveal>
  );
}

// A sentence in the primary colour that opens a lead or a caption.
export function Strong({ children }: { children: ReactNode }) {
  return <span className={home.strong}>{children}</span>;
}
