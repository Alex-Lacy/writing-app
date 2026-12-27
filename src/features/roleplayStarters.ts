// Ready-made games to start from: a world, stats, endings and an opening. Everything can be changed after.
import type { RpEnding, RpStat } from '../types';

type Limit = { stat: string; op: '>=' | '<='; value: number };
export interface Starter {
  id: string;
  /** Also the story's title. */
  title: string;
  blurb: string;
  background: string;
  opening: string;
  tags: string[];
  stats: Omit<RpStat, 'id'>[];
  endings: (Omit<RpEnding, 'id' | 'stats'> & { stats?: Limit[] })[];
}

export const STARTERS: Starter[] = [
  {
    id: 'academy',
    title: 'Isekai academy',
    blurb: 'Summoned from modern Earth into a magic academy, as yourself.',
    background: `World: Aurelith, a fantasy world of kingdoms, dungeons and old gods. Every few decades the Summoning Bell rings and someone from Earth arrives with a gift nobody can predict.
Setting: Caer Lunaris, an academy for adult adventurers, mages and knights (every student is 18 or older; many are in their twenties or beyond). Houses compete in duels, dungeon trials and exams, and rank decides rooms, meals and respect.
The player's character has just been summoned from modern Earth and enrolled as a first-year. They remember their old life, know nothing of local customs, and people are curious, wary or amused.
Tone: adventure and comedy with real danger underneath; friendships and rivalries matter as much as power.`,
    opening: 'The player\'s character wakes on the cold floor of the summoning hall, in the clothes they wore on Earth, while a ring of robed examiners argues about whether the ritual went wrong.',
    tags: ['isekai', 'fantasy', 'magic academy', 'adventure', 'comedy'],
    stats: [
      { name: 'HP', icon: '❤️', min: 0, max: 100, start: 100, rule: 'Falls when hurt or exhausted; rises with rest and healing. At 0 the character collapses and wakes later with a lasting cost.' },
      { name: 'Mana', icon: '🔷', min: 0, max: 100, start: 40, rule: 'Spent on magic and the summoned gift; comes back with rest.' },
      { name: 'Power', icon: '⚔️', min: 0, max: 100, start: 5, rule: 'Rises with training, hard fights won and new skills. Slow: 1 to 4 at a time.' },
      { name: 'Reputation', icon: '🏅', min: 0, max: 100, start: 10, rule: 'How the academy sees them. Rises with public wins and kept promises, falls with scandals and failures.' },
    ],
    endings: [
      { name: 'Champion of Caer Lunaris', rarity: 'SR', when: 'the player wins the academy\'s grand tournament', stats: [{ stat: 'Power', op: '>=', value: 60 }, { stat: 'Reputation', op: '>=', value: 60 }], epilogue: 'The banner of their house goes up over the great hall, and Earth feels like the dream.' },
      { name: 'The Bell Rings Twice', rarity: 'SSR', when: 'the player learns the truth behind the summonings and chooses whether to go home', turn: 25, epilogue: 'The bell can send one person back. Who goes, and who is waiting, depends on the bonds made.', secret: true },
      { name: 'Quiet Graduate', rarity: 'R', turn: 40, epilogue: 'No legend, but a good life: a trade, a circle of friends and a home in a second world.' },
      { name: 'Expelled', rarity: 'N', stats: [{ stat: 'Reputation', op: '<=', value: 0 }], epilogue: 'The gates close behind them. The road outside is wide, and nobody there knows their name.' },
    ],
  },
  {
    id: 'adventurer',
    title: 'Reborn adventurer',
    blurb: 'Dropped into a frontier town with a status window and no money.',
    background: `World: Verdane, a frontier kingdom beside a dungeon that grows a floor deeper every year. Adventurers' guilds rank members from F to S. People from Earth turn up now and then, called Drifters; most don't last a month.
The player's character is a new Drifter with a private status window only they can see, one odd skill that looks useless, and an empty purse.
Work comes from the guild board: escorts, monster hunts, herb gathering, dungeon floors. Money, gear and allies have to be earned. The Demon Lord's generals are moving in the north, and the nobles pretend otherwise.
Tone: classic isekai adventure, with clever use of a weak skill rewarded over brute force.`,
    opening: 'The player\'s character lands in a hay cart outside the town of Fennick at dusk. A status window blinks in front of them, and the cart\'s owner is holding a pitchfork.',
    tags: ['isekai', 'fantasy', 'adventure', 'progression', 'dungeon'],
    stats: [
      { name: 'HP', icon: '❤️', min: 0, max: 100, start: 100, rule: 'Falls when hurt; rises with rest and healing. At 0 they are rescued or captured, and lose something that matters.' },
      { name: 'Level', icon: '⭐', min: 1, max: 50, start: 1, rule: 'Goes up by 1 after a real milestone (a boss, a floor cleared, a hard quest done), never for small things.' },
      { name: 'Gold', icon: '🪙', min: 0, max: 9999, start: 3, rule: 'Earned from quests and loot, spent on food, rooms, gear and bribes. Can change by any amount that fits.' },
      { name: 'Fame', icon: '📣', min: 0, max: 100, start: 0, rule: 'Rises with deeds people hear about. High fame brings better quests and worse enemies.' },
    ],
    endings: [
      { name: 'Slayer of the Demon Lord', rarity: 'SSR', when: 'the player defeats the Demon Lord', stats: [{ stat: 'Level', op: '>=', value: 25 }], epilogue: 'The war ends in one night, and the player has to decide what a hero does with peace.' },
      { name: 'Guildmaster of Fennick', rarity: 'SR', when: 'the player is chosen to lead the guild', stats: [{ stat: 'Fame', op: '>=', value: 60 }], epilogue: 'They now send out the greenhorns, and one of them lands in a hay cart.' },
      { name: 'A Quiet Inn', rarity: 'R', when: 'the player buys a home or business and chooses to settle down', stats: [{ stat: 'Gold', op: '>=', value: 1000 }], epilogue: 'The strongest cook in the kingdom, and the best stew on the frontier.' },
    ],
  },
  {
    id: 'campus',
    title: 'Campus life',
    blurb: 'First year at a modern university with too many clubs and secrets.',
    background: `Setting: Kisaragi University, a present-day campus in a seaside city. Everyone here is an adult student or staff. Term runs on lectures, part-time jobs, club rivalries, festivals and exams.
The player's character is a new first-year who missed orientation week, so everyone else already seems to know each other.
The cultural club is about to be shut down unless it finds members and puts on something worth seeing at the autumn festival, and there is a rumour about a locked room in the old library.
Tone: warm slice of life with comedy, slow friendships, and a light mystery.`,
    opening: 'The player\'s character stands lost in front of the campus map on their first morning, late for a lecture, when three different clubs try to recruit them at once.',
    tags: ['slice of life', 'university', 'comedy', 'mystery', 'slow burn'],
    stats: [
      { name: 'Energy', icon: '🔋', min: 0, max: 100, start: 80, rule: 'Spent by work, study and late nights; comes back with sleep, food and good company.' },
      { name: 'Grades', icon: '📚', min: 0, max: 100, start: 50, rule: 'Rises with study and attended lectures, falls when they are skipped. Moves slowly.' },
      { name: 'Charm', icon: '✨', min: 0, max: 100, start: 20, rule: 'Rises when they handle people well, falls after public embarrassment.' },
      { name: 'Club', icon: '🎭', min: 0, max: 100, start: 0, rule: 'How far the club\'s festival project has come, and how much its members trust them.' },
    ],
    endings: [
      { name: 'Festival of the Year', rarity: 'SR', when: 'the autumn festival takes place', stats: [{ stat: 'Club', op: '>=', value: 70 }], epilogue: 'The club is saved, and the last lantern goes up with everyone\'s names on it.' },
      { name: 'The Locked Room', rarity: 'SSR', when: 'the player opens the locked room in the old library and learns what was hidden there', turn: 15, epilogue: 'The secret changes how the player sees the campus, and one person in it.', secret: true },
      { name: 'Repeating the Year', rarity: 'N', stats: [{ stat: 'Grades', op: '<=', value: 0 }], epilogue: 'Orientation week comes round again, and this time they know the map by heart.' },
    ],
  },
];
