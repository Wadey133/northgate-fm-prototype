// Reference data for the books seed step (Prompt 23b): the contract-only customers, the subcontractors, the towns their
// sites are in, and the office departments. Every company, street and building here is invented.

/** As location_points in migration 020: the point each location code's sites are nearest to. */
export const LOCATION_POINTS: Record<string, { country: "GB" | "IE"; lat: number; lng: number }> = {
  BI01: { country: "GB", lat: 52.4862, lng: -1.8904 }, BR01: { country: "GB", lat: 51.4545, lng: -2.5879 }, CA01: { country: "GB", lat: 51.4816, lng: -3.1791 },
  CK01: { country: "IE", lat: 51.8985, lng: -8.4756 }, DU01: { country: "IE", lat: 53.3498, lng: -6.2603 }, ED01: { country: "GB", lat: 55.9533, lng: -3.1883 },
  GL01: { country: "GB", lat: 55.8642, lng: -4.2518 }, HU01: { country: "GB", lat: 53.7676, lng: -0.3274 }, LC01: { country: "GB", lat: 52.6369, lng: -1.1398 },
  LE01: { country: "GB", lat: 53.7997, lng: -1.5492 }, LI01: { country: "GB", lat: 53.4084, lng: -2.9916 }, LO01: { country: "GB", lat: 51.59, lng: -0.11 },
  LO02: { country: "GB", lat: 51.42, lng: -0.09 }, MA01: { country: "GB", lat: 53.4808, lng: -2.2426 }, NE01: { country: "GB", lat: 54.9783, lng: -1.6178 },
  NO01: { country: "GB", lat: 52.9548, lng: -1.1581 }, NR01: { country: "GB", lat: 52.6309, lng: 1.2974 }, SH01: { country: "GB", lat: 53.3811, lng: -1.4701 },
  SO01: { country: "GB", lat: 50.9097, lng: -1.4044 }, TE01: { country: "GB", lat: 54.5742, lng: -1.235 }, WA01: { country: "GB", lat: 53.6833, lng: -1.4977 },
  YO01: { country: "GB", lat: 53.959, lng: -1.0815 },
};
/** As seg4_values in migration 019: each location's region. */
export const REGION: Record<string, string> = {
  BI01: "MID0", NO01: "MID0", LC01: "MID0", BR01: "STH0", LO01: "STH0", LO02: "STH0", SO01: "STH0", NR01: "STH0", CA01: "WAL0", ED01: "SCO0", GL01: "SCO0",
  HU01: "NTH0", LE01: "NTH0", LI01: "NTH0", MA01: "NTH0", NE01: "NTH0", SH01: "NTH0", TE01: "NTH0", WA01: "NTH0", YO01: "NTH0", DU01: "IE00", CK01: "IE00",
};
/** The field engineering cost centre (seg3) for a location, as fm.invoice_line_segments() works it out. */
export const costCentreFor = (location: string) => {
  const r = REGION[location];
  return r === "IE00" ? "1130" : r === "NTH0" || r === "SCO0" ? "1110" : "1120";
};

/** Where sites can be: a town near each location point, its postcode districts and some districts of the town. */
export const TOWNS: Record<string, { town: string; county: string; districts: string[]; localities: string[] }> = {
  LE01: { town: "Leeds", county: "West Yorkshire", districts: ["LS9", "LS10", "LS11", "LS12"], localities: ["Hunslet", "Holbeck", "Armley", "Cross Green"] },
  WA01: { town: "Wakefield", county: "West Yorkshire", districts: ["WF1", "WF2"], localities: ["Thornes", "Lupset", "Belle Vue"] },
  YO01: { town: "York", county: "North Yorkshire", districts: ["YO10", "YO26", "YO30"], localities: ["Clifton", "Acomb", "Fulford"] },
  HU01: { town: "Hull", county: "East Riding of Yorkshire", districts: ["HU2", "HU3", "HU8"], localities: ["Sculcoates", "Marfleet", "Drypool"] },
  SH01: { town: "Sheffield", county: "South Yorkshire", districts: ["S2", "S3", "S9"], localities: ["Attercliffe", "Kelham Island", "Heeley"] },
  NE01: { town: "Newcastle upon Tyne", county: "Tyne and Wear", districts: ["NE1", "NE4", "NE6"], localities: ["Byker", "Elswick", "Ouseburn"] },
  TE01: { town: "Middlesbrough", county: "North Yorkshire", districts: ["TS1", "TS2", "TS3"], localities: ["Linthorpe", "North Ormesby", "Grove Hill"] },
  MA01: { town: "Manchester", county: "Greater Manchester", districts: ["M4", "M12", "M15"], localities: ["Ancoats", "Ardwick", "Hulme"] },
  LI01: { town: "Liverpool", county: "Merseyside", districts: ["L3", "L5", "L8"], localities: ["Vauxhall", "Everton", "Toxteth"] },
  BI01: { town: "Birmingham", county: "West Midlands", districts: ["B5", "B7", "B9"], localities: ["Digbeth", "Nechells", "Bordesley"] },
  NO01: { town: "Nottingham", county: "Nottinghamshire", districts: ["NG1", "NG2", "NG7"], localities: ["Sneinton", "Lenton", "The Meadows"] },
  LC01: { town: "Leicester", county: "Leicestershire", districts: ["LE1", "LE2", "LE4"], localities: ["Belgrave", "Aylestone", "Highfields"] },
  LO01: { town: "London", county: "Greater London", districts: ["N7", "N17", "N22"], localities: ["Holloway", "Tottenham", "Wood Green"] },
  LO02: { town: "London", county: "Greater London", districts: ["SE1", "SE5", "SE15"], localities: ["Southwark", "Camberwell", "Peckham"] },
  BR01: { town: "Bristol", county: "Bristol", districts: ["BS1", "BS2", "BS5"], localities: ["Redcliffe", "St Philips", "Easton"] },
  SO01: { town: "Southampton", county: "Hampshire", districts: ["SO14", "SO15", "SO17"], localities: ["Bevois Valley", "Shirley", "Portswood"] },
  NR01: { town: "Norwich", county: "Norfolk", districts: ["NR1", "NR2", "NR3"], localities: ["Thorpe Hamlet", "Lakenham", "Mile Cross"] },
  GL01: { town: "Glasgow", county: "Glasgow City", districts: ["G1", "G4", "G40"], localities: ["Merchant City", "Townhead", "Bridgeton"] },
  ED01: { town: "Edinburgh", county: "City of Edinburgh", districts: ["EH6", "EH7", "EH11"], localities: ["Leith", "Abbeyhill", "Gorgie"] },
  CA01: { town: "Cardiff", county: "Cardiff", districts: ["CF10", "CF11", "CF24"], localities: ["Butetown", "Canton", "Splott"] },
  DU01: { town: "Dublin", county: "Co. Dublin", districts: ["D08", "D12", "D15"], localities: ["Inchicore", "Walkinstown", "Blanchardstown"] },
  CK01: { town: "Cork", county: "Co. Cork", districts: ["T12", "T23"], localities: ["Ballintemple", "Blackpool"] },
};
export const STREET_STEMS = ["Foundry", "Mill", "Canal", "Wharf", "Station", "Chapel", "Granary", "Ropery", "Tannery", "Kiln", "Forge", "Weavers", "Brewery", "Quarry", "Orchard", "Meadow", "Pottery", "Saddlers"];
export const STREET_KINDS = ["Way", "Road", "Street", "Lane", "Park", "Court", "Place"];

export type ServiceLine = "MEC" | "CLN" | "SEC";
export type Payer = "prompt" | "normal" | "slow";
export interface FeeCustomer {
  key: string;
  name: string;
  short: string; // for site names
  sector: string;
  siteType: string;
  clientManager: string; // user display name
  line: ServiceLine;
  fee: number; // a month, net, in the company's currency
  terms: 30 | 45 | 60;
  payer: Payer;
  locations: string[]; // one site at each, the first is where the invoices go
  llp?: boolean;
  ie?: boolean;
}

// Hard FM (planned maintenance, delivered by our engineers), then cleaning and security (delivered by subcontractors).
export const FEE_CUSTOMERS: FeeCustomer[] = [
  { key: "thw", name: "Thornwick Healthcare Partnership LLP", short: "Thornwick", sector: "Healthcare (hospitals and clinics)", siteType: "Hospital", clientManager: "Hannah Lowther", line: "MEC", fee: 420000, terms: 30, payer: "normal", locations: ["LE01", "WA01", "YO01", "HU01"], llp: true },
  { key: "kmu", name: "Kestrelmoor University Estates Ltd", short: "Kestrelmoor University", sector: "Higher education", siteType: "University campus", clientManager: "Marcus Oyelaran", line: "MEC", fee: 360000, terms: 45, payer: "prompt", locations: ["NE01", "TE01", "NE01"] },
  { key: "brp", name: "Brackenholt Retail Parks plc", short: "Brackenholt", sector: "Retail parks", siteType: "Retail park", clientManager: "Priya Raman", line: "MEC", fee: 310000, terms: 45, payer: "slow", locations: ["MA01", "LI01", "BI01"] },
  { key: "adc", name: "Ashgill Data Centres Ltd", short: "Ashgill", sector: "Data centres", siteType: "Data centre", clientManager: "Hannah Lowther", line: "MEC", fee: 260000, terms: 30, payer: "prompt", locations: ["LO01", "LO02"] },
  { key: "mcg", name: "Merewood Care Group Ltd", short: "Merewood", sector: "Residential care", siteType: "Care home", clientManager: "Priya Raman", line: "MEC", fee: 230000, terms: 30, payer: "normal", locations: ["SH01", "NO01", "LC01"] },
  { key: "spu", name: "Saltrigg Pharmaceuticals UK Ltd", short: "Saltrigg", sector: "Pharmaceutical manufacturing", siteType: "Manufacturing and laboratories", clientManager: "Marcus Oyelaran", line: "MEC", fee: 200000, terms: 30, payer: "normal", locations: ["TE01", "NE01"] },
  { key: "coe", name: "Corvedale Office Estates plc", short: "Corvedale", sector: "Office estates", siteType: "Office building", clientManager: "Hannah Lowther", line: "MEC", fee: 175000, terms: 45, payer: "slow", locations: ["LO01", "BR01"] },
  { key: "fat", name: "Fernleigh Academies Trust", short: "Fernleigh Academy", sector: "Education (academy trust)", siteType: "Secondary school", clientManager: "Marcus Oyelaran", line: "MEC", fee: 150000, terms: 30, payer: "normal", locations: ["BI01", "LC01"] },
  { key: "gml", name: "Glenmorrow Leisure Ltd", short: "Glenmorrow", sector: "Leisure centres", siteType: "Leisure centre", clientManager: "Priya Raman", line: "MEC", fee: 130000, terms: 30, payer: "normal", locations: ["GL01", "ED01"] },
  { key: "lcs", name: "Lindisgarth Cold Storage Ltd", short: "Lindisgarth", sector: "Cold storage", siteType: "Cold store", clientManager: "Hannah Lowther", line: "MEC", fee: 110000, terms: 30, payer: "normal", locations: ["HU01", "YO01"] },
  { key: "wvh", name: "Wyvernhurst Hotels Ltd", short: "Wyvernhurst Hotel", sector: "Hospitality", siteType: "Hotel", clientManager: "Marcus Oyelaran", line: "MEC", fee: 90000, terms: 30, payer: "prompt", locations: ["CA01", "BR01"] },
  { key: "qha", name: "Quarrendon Homes Ltd", short: "Quarrendon", sector: "Social housing", siteType: "Housing scheme", clientManager: "Priya Raman", line: "MEC", fee: 75000, terms: 30, payer: "normal", locations: ["NR01"] },
  { key: "tme", name: "Tallowmere Engineering Ltd", short: "Tallowmere", sector: "Manufacturing", siteType: "Factory", clientManager: "Hannah Lowther", line: "MEC", fee: 60000, terms: 30, payer: "normal", locations: ["SO01"] },
  { key: "rsc", name: "Rookhaven Shopping Centres Ltd", short: "Rookhaven", sector: "Shopping centres", siteType: "Shopping centre", clientManager: "Priya Raman", line: "CLN", fee: 190000, terms: 30, payer: "normal", locations: ["MA01", "SH01"] },
  { key: "bti", name: "Bellstrand Transport Interchanges Ltd", short: "Bellstrand", sector: "Transport interchanges", siteType: "Bus and rail interchange", clientManager: "Marcus Oyelaran", line: "CLN", fee: 150000, terms: 30, payer: "normal", locations: ["NE01", "LE01"] },
  { key: "oop", name: "Oakhanger Office Parks Ltd", short: "Oakhanger", sector: "Office parks", siteType: "Office park", clientManager: "Hannah Lowther", line: "CLN", fee: 120000, terms: 45, payer: "prompt", locations: ["LO02", "SO01"] },
  { key: "ccg", name: "Cresswold College Group", short: "Cresswold College", sector: "Further education", siteType: "College campus", clientManager: "Marcus Oyelaran", line: "CLN", fee: 100000, terms: 30, payer: "normal", locations: ["NO01", "LC01"] },
  { key: "hmc", name: "Hadleigh Moor Clinics Ltd", short: "Hadleigh Moor", sector: "Private clinics", siteType: "Clinic", clientManager: "Hannah Lowther", line: "CLN", fee: 85000, terms: 30, payer: "slow", locations: ["LE01"] },
  { key: "ddl", name: "Dunmarsh Distribution Ltd", short: "Dunmarsh", sector: "Logistics and distribution", siteType: "Distribution centre", clientManager: "Priya Raman", line: "CLN", fee: 65000, terms: 30, payer: "normal", locations: ["BI01"] },
  { key: "fbc", name: "Ferrowby Business Centres Ltd", short: "Ferrowby", sector: "Serviced offices", siteType: "Business centre", clientManager: "Priya Raman", line: "CLN", fee: 50000, terms: 30, payer: "normal", locations: ["CA01"] },
  { key: "sdl", name: "Silverdyke Laboratories Ltd", short: "Silverdyke", sector: "Research laboratories", siteType: "Laboratories", clientManager: "Marcus Oyelaran", line: "CLN", fee: 35000, terms: 30, payer: "normal", locations: ["ED01"] },
  { key: "nmp", name: "Northmarsh Ports Ltd", short: "Northmarsh", sector: "Ports", siteType: "Port terminal", clientManager: "Hannah Lowther", line: "SEC", fee: 160000, terms: 45, payer: "normal", locations: ["HU01", "TE01"] },
  { key: "clp", name: "Cadwell Logistics Parks plc", short: "Cadwell", sector: "Logistics parks", siteType: "Logistics park", clientManager: "Priya Raman", line: "SEC", fee: 130000, terms: 45, payer: "slow", locations: ["WA01", "SH01"] },
  { key: "erg", name: "Elmscar Retail Group Ltd", short: "Elmscar", sector: "Retail", siteType: "Retail store", clientManager: "Marcus Oyelaran", line: "SEC", fee: 95000, terms: 30, payer: "normal", locations: ["LI01", "MA01"] },
  { key: "kws", name: "Kelderwood Studios Ltd", short: "Kelderwood", sector: "Film and television studios", siteType: "Studio complex", clientManager: "Hannah Lowther", line: "SEC", fee: 80000, terms: 30, payer: "prompt", locations: ["LO01"] },
  { key: "sbe", name: "Stonebeck Energy Ltd", short: "Stonebeck", sector: "Energy", siteType: "Energy centre", clientManager: "Priya Raman", line: "SEC", fee: 60000, terms: 30, payer: "normal", locations: ["GL01"] },
  { key: "msc", name: "Marlcombe Science Campus Ltd", short: "Marlcombe", sector: "Science campus", siteType: "Science campus", clientManager: "Marcus Oyelaran", line: "SEC", fee: 45000, terms: 30, payer: "normal", locations: ["NR01"] },
  { key: "gvl", name: "Gatherley Venues Ltd", short: "Gatherley", sector: "Conference venues", siteType: "Conference venue", clientManager: "Hannah Lowther", line: "SEC", fee: 30000, terms: 30, payer: "normal", locations: ["BR01"] },
  // Ireland, in euro
  { key: "ahg", name: "Ardmoyle Healthcare Group DAC", short: "Ardmoyle", sector: "Healthcare (clinics)", siteType: "Clinic", clientManager: "Niamh Cassidy", line: "MEC", fee: 20000, terms: 30, payer: "normal", locations: ["DU01", "DU01"], ie: true },
  { key: "krp", name: "Kilbrannon Retail Parks Ltd", short: "Kilbrannon", sector: "Retail parks", siteType: "Retail park", clientManager: "Niamh Cassidy", line: "CLN", fee: 34000, terms: 30, payer: "slow", locations: ["DU01", "DU01"], ie: true },
  { key: "rds", name: "Rathcorran Data Services Ltd", short: "Rathcorran", sector: "Data centres", siteType: "Data centre", clientManager: "Niamh Cassidy", line: "SEC", fee: 26000, terms: 30, payer: "prompt", locations: ["DU01"], ie: true },
];

/** Subcontractors. Cleaning and security subcontractors deliver whole contracts; specialists work across hard FM. */
export interface Subcontractor { key: string; name: string; does: "CLN" | "SEC" | "specialist"; ie?: boolean }
export const SUBCONTRACTORS: Subcontractor[] = [
  { key: "larchfield", name: "Larchfield Cleaning Services Ltd", does: "CLN" },
  { key: "hexmoor", name: "Hexmoor Commercial Cleaning Ltd", does: "CLN" },
  { key: "calverdale", name: "Calverdale Hygiene Services Ltd", does: "CLN" },
  { key: "wardstone", name: "Wardstone Security Services Ltd", does: "SEC" },
  { key: "harrowfell", name: "Harrowfell Guarding Ltd", does: "SEC" },
  { key: "liftmere", name: "Liftmere Elevator Services Ltd", does: "specialist" },
  { key: "emberline", name: "Emberline Fire Systems Ltd", does: "specialist" },
  { key: "tarnbeck", name: "Tarnbeck Water Hygiene Ltd", does: "specialist" },
  { key: "glasmore", name: "Glasmore Cleaning Services Ireland Ltd", does: "CLN", ie: true },
  { key: "ballinure", name: "Ballinure Security Ltd", does: "SEC", ie: true },
  { key: "corrstown", name: "Corrstown Fire and Lift Services Ltd", does: "specialist", ie: true },
];

/** Office and field management staff by cost centre: headcount and average salary a year. */
// Each department sits at a location (seg4): head office in Leeds, the southern field managers in London, Ireland in Dublin.
export const HEAD_OFFICE = "LE01";
export const DEPARTMENTS: { costCentre: string; name: string; staff: number; salary: number; location?: string; ie?: boolean }[] = [
  { costCentre: "1110", name: "Field management, North", staff: 12, salary: 52000 },
  { costCentre: "1120", name: "Field management, South", staff: 10, salary: 52000, location: "LO01" },
  { costCentre: "1200", name: "Helpdesk", staff: 26, salary: 27000 },
  { costCentre: "1300", name: "Planning and scheduling", staff: 18, salary: 33000 },
  { costCentre: "2100", name: "Finance", staff: 14, salary: 44000 },
  { costCentre: "2200", name: "People", staff: 7, salary: 42000 },
  { costCentre: "2300", name: "Technology", staff: 9, salary: 55000 },
  { costCentre: "2400", name: "Fleet management", staff: 6, salary: 38000 },
  { costCentre: "2500", name: "Procurement", staff: 5, salary: 40000 },
  // Ireland: the Dublin office (client manager, finance, helpdesk), in euro
  { costCentre: "1130", name: "Dublin office", staff: 3, salary: 46000, location: "DU01", ie: true },
];
