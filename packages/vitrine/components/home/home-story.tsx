import { CollisionSection } from "./collision";
import { CopiesSection } from "./copies";
import { EpicsSection } from "./epics";
import { ExtrasSection } from "./extras";
import { Finale } from "./finale";
import { HighlightsSection } from "./highlights";
import home from "./home.module.css";
import { MatrixSection } from "./matrix";
import { ParallelSection } from "./parallel";
import { ReviewSection } from "./review";
import { SetupSection } from "./setup";
import { StatementSection } from "./statement";
import { TrustSection } from "./trust";

// The home page's story, under the hero: plain black, one section after the
// other, in the order DESIGN.md gives, then the finale on the landscape.
// The 3D stage behind the page stops drawing while the black covers it.
export function HomeStory() {
  return (
    <>
      <div className={home.story} data-home-story>
        <HighlightsSection />
        <StatementSection />
        <CollisionSection />
        <CopiesSection />
        <MatrixSection />
        <SetupSection />
        <ReviewSection />
        <ParallelSection />
        <EpicsSection />
        <ExtrasSection />
        <TrustSection />
        <div className={home.sectionLast} />
      </div>
      <Finale />
    </>
  );
}
