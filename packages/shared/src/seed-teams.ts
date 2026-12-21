/**
 * Fictional teams and players only (plan I-13). Any resemblance to real people is
 * coincidental. Batting order 1–11; positions 6–11 can bowl (6 bowlers ≥ the 5 a
 * T20 innings needs with a 4-over limit).
 */
export interface SeedPlayer {
  name: string;
  shortName: string;
  role: 'bat' | 'bowl' | 'ar' | 'wk';
  batSkill: number;
  bowlSkill: number;
  bowlType: 'pace' | 'spin' | null;
}

export interface SeedTeam {
  name: string;
  shortCode: string;
  color: string;
  players: SeedPlayer[];
}

const ROLES: SeedPlayer['role'][] = [
  'bat',
  'bat',
  'bat',
  'bat',
  'wk',
  'ar',
  'ar',
  'bowl',
  'bowl',
  'bowl',
  'bowl',
];
const BAT_SKILL = [78, 74, 82, 70, 66, 62, 58, 40, 30, 24, 18];
const BOWL_SKILL = [0, 0, 0, 0, 0, 55, 60, 76, 72, 70, 80];
const BOWL_TYPE: SeedPlayer['bowlType'][] = [
  null,
  null,
  null,
  null,
  null,
  'spin',
  'pace',
  'pace',
  'spin',
  'spin',
  'pace',
];

function squad(names: string[]): SeedPlayer[] {
  if (names.length !== 11) throw new Error('a squad needs 11 names');
  return names.map((name, i) => {
    const [first = '', ...rest] = name.split(' ');
    return {
      name,
      shortName: `${first.charAt(0)}. ${rest.join(' ')}`,
      role: ROLES[i] ?? 'bat',
      batSkill: BAT_SKILL[i] ?? 20,
      bowlSkill: BOWL_SKILL[i] ?? 0,
      bowlType: BOWL_TYPE[i] ?? null,
    };
  });
}

export const SEED_TEAMS: SeedTeam[] = [
  {
    name: 'Monsoon Kings',
    shortCode: 'MNK',
    color: '#1f6feb',
    players: squad([
      'Arnav Velankar',
      'Kabir Thakkar',
      'Ishaan Mehrotra',
      'Rohan Deshmane',
      'Vedant Kulkarni',
      'Aarush Pillai',
      'Neel Banerji',
      'Tanmay Joshipura',
      'Yash Raghuvanshi',
      'Pranav Iyengar',
      'Dhruv Mahadik',
    ]),
  },
  {
    name: 'Coastal Chargers',
    shortCode: 'CCH',
    color: '#d97706',
    players: squad([
      'Siddharth Konkar',
      'Aditya Nambisan',
      'Varun Shenoy',
      'Karthik Alvares',
      'Nikhil Fernandes',
      'Omkar Salgaonkar',
      'Rahul Kamath',
      'Sameer Bhandarkar',
      'Tejas Prabhudesai',
      'Manav Rebello',
      'Harsh Naik',
    ]),
  },
  {
    name: 'Highland Hawks',
    shortCode: 'HLH',
    color: '#15803d',
    players: squad([
      'Ayaan Rawatpal',
      'Devansh Negiwal',
      'Kunal Bisht',
      'Mihir Chauhanpuri',
      'Parth Thapliyal',
      'Rudra Kandari',
      'Shaurya Butola',
      'Uday Dhyani',
      'Vihaan Semwal',
      'Atharv Panwar',
      'Krish Bhandari',
    ]),
  },
  {
    name: 'Riverside Rangers',
    shortCode: 'RVR',
    color: '#b91c1c',
    players: squad([
      'Laksh Mohapatra',
      'Reyansh Sahoo',
      'Arjun Pattnaik',
      'Gaurav Dashpati',
      'Hrithik Mishrani',
      'Jai Senapati',
      'Kian Routray',
      'Madhav Behera',
      'Nakul Swain',
      'Ojas Pradhan',
      'Ritvik Mohanty',
    ]),
  },
];

export const DEMO_STREAM_PUBLIC_ID = 'demo';
