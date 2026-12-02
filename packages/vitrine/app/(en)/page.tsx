import { JsonLd } from '@/components/json-ld'
import { SiteHeader } from '@/components/site-header'
import { HomeStory } from '@/components/home/home-story'
import { StoryStage } from '@/components/story/story-stage'
import { LandingHero } from '@/app/scroll-story'
import { createIndexablePageMetadata } from '@/lib/seo'
import { homepageStructuredData } from '@/lib/structured-data'

export const metadata = createIndexablePageMetadata({
  title: "Blame — Don't just read the diff. See your app run.",
  description:
    'Free, open-source desktop app that runs coding agents in parallel and gives every task its own running copy of your app: branch, containers, ports, and database. No account needed.',
  canonicalPath: '/',
})

export default function Home() {
  return (
    <>
      <JsonLd id="homepage-structured-data" data={homepageStructuredData} />
      {/* No background here: the story stage is fixed behind the page. */}
      <main className="marketing-page min-h-screen overflow-x-clip text-white">
        <StoryStage />
        <SiteHeader />
        <LandingHero />
        <HomeStory />
      </main>
    </>
  )
}
