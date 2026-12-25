/** Deterministic name generation: Indian + international names for citizens and tourists. */
import type { Rng } from './rng';

const INDIAN_MALE = [
  'Aarav', 'Vivaan', 'Aditya', 'Vihaan', 'Arjun', 'Sai', 'Reyansh', 'Ayaan', 'Krishna', 'Ishaan',
  'Rohan', 'Rahul', 'Amit', 'Rajesh', 'Suresh', 'Vikram', 'Karthik', 'Nikhil', 'Sanjay', 'Deepak',
  'Manish', 'Anil', 'Harish', 'Pranav', 'Siddharth', 'Varun', 'Neeraj', 'Yash', 'Dev', 'Om',
  'Kabir', 'Rudra', 'Aryan', 'Abhishek', 'Gaurav', 'Ravi', 'Kiran', 'Ajay', 'Vinay', 'Prakash',
];

const INDIAN_FEMALE = [
  'Saanvi', 'Ananya', 'Aadhya', 'Aarohi', 'Diya', 'Ira', 'Anika', 'Navya', 'Myra', 'Sara',
  'Kiara', 'Pari', 'Anvi', 'Prisha', 'Riya', 'Aisha', 'Kavya', 'Meera', 'Priya', 'Pooja',
  'Neha', 'Shreya', 'Anjali', 'Lakshmi', 'Sneha', 'Divya', 'Nisha', 'Radha', 'Sunita', 'Kamala',
  'Geeta', 'Rekha', 'Swati', 'Deepika', 'Vidya', 'Ishita', 'Tanvi', 'Nandini', 'Aditi', 'Jyoti',
];

const INDIAN_LAST = [
  'Sharma', 'Verma', 'Gupta', 'Agarwal', 'Bansal', 'Mishra', 'Tiwari', 'Pandey', 'Joshi', 'Desai',
  'Patel', 'Shah', 'Mehta', 'Reddy', 'Rao', 'Naidu', 'Iyer', 'Iyengar', 'Krishnan', 'Nair',
  'Menon', 'Pillai', 'Bose', 'Chatterjee', 'Banerjee', 'Mukherjee', 'Das', 'Sen', 'Dutta', 'Ghosh',
  'Singh', 'Kaur', 'Gill', 'Bedi', 'Chopra', 'Malhotra', 'Kapoor', 'Khanna', 'Sethi', 'Arora',
  'Bhatia', 'Jain', 'Kulkarni', 'Deshmukh', 'Patil', 'Jadhav', 'Shinde', 'Chavan', 'Naik', 'Gowda',
  'Hegde', 'Shetty', 'Kamath', 'Pai', 'Khan', 'Ansari', 'Qureshi', 'Sheikh', 'Fernandes', 'Pinto',
];

interface NamePool {
  first: string[];
  last: string[];
}

const WESTERN: NamePool = {
  first: [
    'James', 'Emma', 'Liam', 'Olivia', 'Noah', 'Ava', 'Ethan', 'Sophia', 'Lucas', 'Mia',
    'Mason', 'Isabella', 'Logan', 'Amelia', 'Elijah', 'Harper', 'Oliver', 'Evelyn', 'Jacob', 'Abigail',
    'Daniel', 'Emily', 'Henry', 'Ella', 'Jack', 'Grace', 'Leo', 'Chloe', 'Owen', 'Lily',
  ],
  last: [
    'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Miller', 'Davis', 'Wilson', 'Anderson', 'Taylor',
    'Thomas', 'Moore', 'Martin', 'Jackson', 'Thompson', 'White', 'Harris', 'Clark', 'Lewis', 'Walker',
    'Hall', 'Young', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams', 'Nelson', 'Carter',
  ],
};

const EURO: NamePool = {
  first: [
    'Lukas', 'Sophie', 'Felix', 'Marie', 'Jonas', 'Anna', 'Leon', 'Lea', 'Paul', 'Clara',
    'Matteo', 'Giulia', 'Lorenzo', 'Chiara', 'Hugo', 'Camille', 'Louis', 'Manon', 'Pieter', 'Sanne',
  ],
  last: [
    'Müller', 'Schmidt', 'Schneider', 'Fischer', 'Weber', 'Meyer', 'Wagner', 'Becker', 'Rossi', 'Russo',
    'Ferrari', 'Esposito', 'Bianchi', 'Dubois', 'Lefèvre', 'Moreau', 'Laurent', 'Jansen', 'de Vries', 'Bakker',
  ],
};

const EAST_ASIAN: NamePool = {
  first: [
    'Wei', 'Mei', 'Hiroshi', 'Yuki', 'Haruto', 'Sakura', 'Ren', 'Aoi', 'Min-jun', 'Seo-yeon',
    'Ji-ho', 'Ha-eun', 'Chen', 'Li', 'Kenji', 'Emi', 'Daichi', 'Hana', 'Jin', 'Soo-ah',
  ],
  last: [
    'Wang', 'Li', 'Zhang', 'Liu', 'Chen', 'Yang', 'Huang', 'Zhao', 'Sato', 'Suzuki',
    'Takahashi', 'Tanaka', 'Watanabe', 'Kim', 'Park', 'Lee', 'Choi', 'Jung', 'Kang', 'Cho',
  ],
};

const GLOBAL_SOUTH: NamePool = {
  first: [
    'Kwame', 'Ama', 'Chidi', 'Ngozi', 'Tunde', 'Funke', 'Kofi', 'Akosua', 'Sipho', 'Thandi',
    'Omar', 'Layla', 'Yusuf', 'Fatima', 'Rashid', 'Amira', 'Diego', 'Valentina', 'Mateo', 'Camila',
    'Rafael', 'Isabela', 'Santiago', 'Lucía', 'Andrés', 'Sofía', 'Carlos', 'Elena', 'Tomás', 'Mariana',
  ],
  last: [
    'Mensah', 'Okafor', 'Adeyemi', 'Balogun', 'Nkosi', 'Dlamini', 'Hassan', 'Hussain', 'Rahman', 'Khalil',
    'García', 'Rodríguez', 'Martínez', 'López', 'González', 'Pérez', 'Sánchez', 'Ramírez', 'Torres', 'Flores',
  ],
};

const POOLS: NamePool[] = [WESTERN, EURO, EAST_ASIAN, GLOBAL_SOUTH];

/**
 * Generate a plausible resident name. Defaults to a mostly-Indian mix (the game is set in India),
 * tourists get a fully international mix.
 */
export function randomPersonName(rng: Rng, opts: { tourist?: boolean; indianChance?: number } = {}): string {
  const indianChance = opts.indianChance ?? (opts.tourist ? 0.3 : 0.78);
  if (rng.next() < indianChance) {
    const female = rng.next() < 0.5;
    const first = rng.pick(female ? INDIAN_FEMALE : INDIAN_MALE);
    return `${first} ${rng.pick(INDIAN_LAST)}`;
  }
  const pool = rng.pick(POOLS);
  return `${rng.pick(pool.first)} ${rng.pick(pool.last)}`;
}

/** Household surname helper: same surname as the first resident. */
export function surnameOf(fullName: string): string {
  const i = fullName.lastIndexOf(' ');
  return i >= 0 ? fullName.slice(i + 1) : fullName;
}

/** Deterministic clothing colour from a string id. */
export function colorFromKey(key: string): [number, number, number] {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const palettes: [number, number, number][] = [
    [214, 69, 65], [64, 145, 108], [69, 123, 157], [233, 196, 106], [181, 101, 118],
    [244, 162, 97], [42, 157, 143], [142, 202, 230], [188, 108, 37], [123, 44, 191],
  ];
  return palettes[(h >>> 0) % palettes.length];
}
