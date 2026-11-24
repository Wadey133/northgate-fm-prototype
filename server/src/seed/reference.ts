// Fixed synthetic reference data for Northgate FM. Every organisation, person, street and number here is invented.
// Towns are real places for realism; street names, buildings, UPRNs and company numbers are made up.

export type AssetType = "boiler" | "chiller" | "pump" | "ahu" | "water_heater" | "heat_exchanger" | "pressurisation_unit";
export type Skill = "gas" | "hvac" | "refrigeration" | "electrical" | "water_hygiene";

export interface UserDef {
  key: string;
  name: string;
  role: "engineer" | "client_manager" | "finance" | "board" | "auditor" | "scheduler" | "admin";
  device: string;
}

export const USERS: UserDef[] = [
  { key: "platform", name: "Northgate Platform", role: "admin", device: "platform-core" },
  { key: "hannah", name: "Hannah Lowther", role: "client_manager", device: "laptop-hl-01" },
  { key: "marcus", name: "Marcus Oyelaran", role: "client_manager", device: "laptop-mo-01" },
  { key: "priya", name: "Priya Raman", role: "client_manager", device: "laptop-pr-01" },
  { key: "gareth", name: "Gareth Milburn", role: "finance", device: "laptop-gm-01" },
  { key: "joanne", name: "Joanne Kettlewell", role: "scheduler", device: "desktop-helpdesk-02" },
  { key: "fiona", name: "Fiona Ashworth", role: "board", device: "laptop-fa-01" },
  { key: "nikhil", name: "Nikhil Brar", role: "board", device: "laptop-nb-01" },
  { key: "owen", name: "Owen Bradshaw", role: "auditor", device: "laptop-ob-01" },
];

export interface EngineerDef {
  key: string;
  name: string;
  employeeNumber: string;
  skills: Skill[];
  homeArea: string;
  home: { lat: number; lng: number };
  van: { registration: string; makeModel: string; depot: string };
  phone: string;
}

export const ENGINEERS: EngineerDef[] = [
  { key: "sam", name: "Sam Patel", employeeNumber: "NG0112", skills: ["gas", "hvac", "refrigeration", "water_hygiene"], homeArea: "Headingley, Leeds", home: { lat: 53.8231, lng: -1.5794 }, van: { registration: "YK73 NGF", makeModel: "Ford Transit Custom 320 L2", depot: "Leeds" }, phone: "phone-sp-7c21" },
  { key: "aisha", name: "Aisha Rahman", employeeNumber: "NG0127", skills: ["gas", "hvac", "electrical"], homeArea: "Shipley, Bradford", home: { lat: 53.8332, lng: -1.7771 }, van: { registration: "YK72 NGB", makeModel: "Ford Transit Custom 320 L2", depot: "Leeds" }, phone: "phone-ar-19d4" },
  { key: "dan", name: "Dan Whitaker", employeeNumber: "NG0098", skills: ["hvac", "electrical", "water_hygiene"], homeArea: "Ossett, Wakefield", home: { lat: 53.6797, lng: -1.5803 }, van: { registration: "YJ71 NGW", makeModel: "Vauxhall Vivaro L2", depot: "Wakefield" }, phone: "phone-dw-4e0a" },
  { key: "tom", name: "Tom Hebden", employeeNumber: "NG0141", skills: ["gas", "hvac", "refrigeration"], homeArea: "Acomb, York", home: { lat: 53.9551, lng: -1.1254 }, van: { registration: "YK22 NGY", makeModel: "Ford Transit Custom 320 L2", depot: "York" }, phone: "phone-th-b38f" },
  { key: "ellie", name: "Ellie Forster", employeeNumber: "NG0153", skills: ["gas", "hvac", "water_hygiene"], homeArea: "Cottingham, East Riding", home: { lat: 53.7812, lng: -0.4149 }, van: { registration: "YK23 NGH", makeModel: "Vauxhall Vivaro L2", depot: "Hull" }, phone: "phone-ef-0b77" },
  { key: "kieran", name: "Kieran Doyle", employeeNumber: "NG0076", skills: ["gas", "hvac", "refrigeration"], homeArea: "Jesmond, Newcastle", home: { lat: 54.9853, lng: -1.6004 }, van: { registration: "NK72 NGN", makeModel: "Ford Transit Custom 320 L2", depot: "Newcastle" }, phone: "phone-kd-5a62" },
  { key: "grace", name: "Grace Armstrong", employeeNumber: "NG0164", skills: ["gas", "electrical", "hvac", "water_hygiene"], homeArea: "Chester-le-Street, County Durham", home: { lat: 54.8578, lng: -1.5741 }, van: { registration: "NK23 NGD", makeModel: "Vauxhall Vivaro L2", depot: "Newcastle" }, phone: "phone-ga-e915" },
  { key: "liam", name: "Liam Pickering", employeeNumber: "NG0089", skills: ["refrigeration", "hvac", "electrical", "gas"], homeArea: "Acklam, Middlesbrough", home: { lat: 54.5452, lng: -1.2497 }, van: { registration: "NK71 NGT", makeModel: "Ford Transit Custom 320 L2", depot: "Teesside" }, phone: "phone-lp-2c08" },
];

export interface CustomerDef {
  key: string;
  name: string;
  companyNumber: string;
  sector: string;
  clientManager: string; // USERS key
  billingEmail: string;
  contract: { hourlyRate: number; callout: number; markupPct: number; termsDays: number };
  slowPayer?: boolean;
}

export const CUSTOMERS: CustomerDef[] = [
  { key: "avhp", name: "Aire Valley Health Partnership LLP", companyNumber: "OC438271", sector: "Healthcare (GP practices)", clientManager: "hannah", billingEmail: "accounts@airevalleyhealth.example", contract: { hourlyRate: 64, callout: 95, markupPct: 15, termsDays: 30 } },
  { key: "tlt", name: "Tynebridge Learning Trust", companyNumber: "09317462", sector: "Education (academy trust)", clientManager: "marcus", billingEmail: "finance@tynebridgetrust.example", contract: { hourlyRate: 58, callout: 85, markupPct: 12, termsDays: 30 } },
  { key: "wcc", name: "Wolds & Coast Care Homes Ltd", companyNumber: "07784519", sector: "Residential care", clientManager: "priya", billingEmail: "payables@woldscoastcare.example", contract: { hourlyRate: 62, callout: 90, markupPct: 15, termsDays: 30 }, slowPayer: true },
  { key: "nlh", name: "Northern Lantern Hotels Ltd", companyNumber: "11250638", sector: "Hospitality", clientManager: "marcus", billingEmail: "ap@northernlantern.example", contract: { hourlyRate: 68, callout: 110, markupPct: 18, termsDays: 45 } },
  { key: "clg", name: "Calder Logistics Group plc", companyNumber: "04621987", sector: "Logistics and distribution", clientManager: "hannah", billingEmail: "invoices@calderlogistics.example", contract: { hourlyRate: 66, callout: 100, markupPct: 15, termsDays: 60 }, slowPayer: true },
  { key: "tsp", name: "Teesway Science Park Ltd", companyNumber: "SC612384", sector: "Science and research campus", clientManager: "priya", billingEmail: "accounts@teeswaypark.example", contract: { hourlyRate: 72, callout: 120, markupPct: 15, termsDays: 30 } },
];

export interface AccessPointDef {
  label: string;
  north: number; // metres from the site point
  east: number;
  words: string;
  instructions: string;
}

export interface SiteDef {
  key: string;
  code: string;
  customer: string;
  name: string;
  siteType: string;
  template: "cooling" | "heating";
  address: { uprn: string; building?: string; street: string; locality?: string; town: string; county: string; postcode: string; lat: number; lng: number };
  contacts: string[];
  accessPoints: AccessPointDef[];
}

export const SITES: SiteDef[] = [
  { key: "rmc", code: "RMC", customer: "avhp", name: "Riverside Medical Centre", siteType: "GP surgery", template: "cooling",
    address: { uprn: "910000418273", building: "Riverside Medical Centre", street: "14 Millrace Walk", locality: "Kirkstall", town: "Leeds", county: "West Yorkshire", postcode: "LS5 3QW", lat: 53.81571, lng: -1.60412 },
    contacts: ["Julie Thwaite (Practice Manager)", "Dr Anil Sethi"],
    accessPoints: [
      { label: "Rear service gate", north: -38, east: 22, words: "///copper.lantern.ribbon", instructions: "Keypad gate off Weir Lane. Code from the helpdesk. Plant room is the green door, second on the left." },
      { label: "Main reception", north: 12, east: -6, words: "///willow.sketch.harbour", instructions: "Sign in at reception. Patients waiting: do not carry tools through the waiting room." },
    ] },
  { key: "hhc", code: "HHC", customer: "avhp", name: "Holmewood Health Centre", siteType: "Health centre", template: "heating",
    address: { uprn: "910000522814", building: "Holmewood Health Centre", street: "2 Fellside Road", locality: "Holmewood", town: "Bradford", county: "West Yorkshire", postcode: "BD4 9QT", lat: 53.76562, lng: -1.72663 },
    contacts: ["Shazia Iqbal (Operations Lead)"],
    accessPoints: [
      { label: "Staff car park entrance", north: -20, east: 30, words: "///pebble.orchard.minute", instructions: "Barrier opens on intercom. Plant room via external door behind the bin store." },
    ] },
  { key: "cbs", code: "CBS", customer: "avhp", name: "Calder Bank Surgery", siteType: "GP surgery", template: "heating",
    address: { uprn: "910000637105", building: "Calder Bank Surgery", street: "61 Tannery Lane", town: "Wakefield", county: "West Yorkshire", postcode: "WF1 4PL", lat: 53.68302, lng: -1.49893 },
    contacts: ["Mark Ellerby (Practice Manager)"],
    accessPoints: [
      { label: "Side door, Tannery Lane", north: 8, east: 25, words: "///amber.toolkit.meadow", instructions: "Ring the bell marked Deliveries. AHU is in the roof void; ladder key held at reception." },
    ] },
  { key: "tao", code: "TAO", customer: "tlt", name: "Tynebridge Academy Ouseburn", siteType: "Secondary school", template: "heating",
    address: { uprn: "450012739604", building: "Tynebridge Academy Ouseburn", street: "Lime Kiln Road", locality: "Byker", town: "Newcastle upon Tyne", county: "Tyne and Wear", postcode: "NE6 2XG", lat: 54.97512, lng: -1.59517 },
    contacts: ["Gary Swales (Site Manager)", "Lorna McKie (Business Manager)"],
    accessPoints: [
      { label: "Site manager's gate", north: -45, east: -30, words: "///canvas.otter.lighthouse", instructions: "DBS badge must be visible at all times. Sign in at the site office. Pupils on site 08:30 to 15:15." },
    ] },
  { key: "tal", code: "TAL", customer: "tlt", name: "Tynebridge Academy Lowfell", siteType: "Primary school", template: "heating",
    address: { uprn: "450012845210", building: "Tynebridge Academy Lowfell", street: "Grangeside Avenue", locality: "Low Fell", town: "Gateshead", county: "Tyne and Wear", postcode: "NE9 6RB", lat: 54.93512, lng: -1.60088 },
    contacts: ["Bev Harland (Site Manager)"],
    accessPoints: [
      { label: "Kitchen delivery yard", north: 18, east: 40, words: "///thimble.garden.rocket", instructions: "Use the yard gate, not the pupil entrance. Boiler house is the brick building by the field." },
    ] },
  { key: "taw", code: "TAW", customer: "tlt", name: "Tynebridge Academy Wearside", siteType: "Secondary school", template: "cooling",
    address: { uprn: "450012951477", building: "Tynebridge Academy Wearside", street: "Rivergate Way", locality: "Pallion", town: "Sunderland", county: "Tyne and Wear", postcode: "SR4 6TH", lat: 54.90514, lng: -1.39022 },
    contacts: ["Craig Ostler (Facilities Officer)"],
    accessPoints: [
      { label: "Sports hall service road", north: -60, east: 15, words: "///marble.puffin.saddle", instructions: "Service road off Rivergate Way. Chiller compound key on the facilities key safe (code from the helpdesk)." },
    ] },
  { key: "lhh", code: "LHH", customer: "wcc", name: "Larkspur House Care Home", siteType: "Care home", template: "heating",
    address: { uprn: "100050731826", building: "Larkspur House", street: "88 Beverley Grange Road", town: "Kingston upon Hull", county: "East Riding of Yorkshire", postcode: "HU5 4NB", lat: 53.76024, lng: -0.37011 },
    contacts: ["Mandy Coultas (Home Manager)"],
    accessPoints: [
      { label: "Rear laundry door", north: -15, east: -22, words: "///velvet.spoon.harvest", instructions: "Residents may be in the garden. Sign the visitors' book. Laundry door leads to the plant room." },
    ] },
  { key: "nlc", code: "NLC", customer: "wcc", name: "Northcliffe Lodge Care Home", siteType: "Care home", template: "heating",
    address: { uprn: "100050846312", building: "Northcliffe Lodge", street: "3 Gorsefield Crescent", locality: "Northstead", town: "Scarborough", county: "North Yorkshire", postcode: "YO12 6RJ", lat: 54.29012, lng: -0.40031 },
    contacts: ["Rachel Pinder (Deputy Manager)"],
    accessPoints: [
      { label: "Staff entrance, east side", north: 10, east: 35, words: "///biscuit.anchor.fable", instructions: "Press the buzzer and wait; doors are coded for resident safety. Plant room under the east stair." },
    ] },
  { key: "mvc", code: "MVC", customer: "wcc", name: "Minster View Care Home", siteType: "Care home", template: "heating",
    address: { uprn: "100050952097", building: "Minster View", street: "27 Hawthorn Rise", locality: "Heworth", town: "York", county: "North Yorkshire", postcode: "YO31 1DQ", lat: 53.97003, lng: -1.06997 },
    contacts: ["Tina Gledhill (Home Manager)"],
    accessPoints: [
      { label: "Car park plant room door", north: -25, east: 10, words: "///kettle.domino.prairie", instructions: "External plant room door in the car park. Key in the coded box beside it." },
    ] },
  { key: "lhy", code: "LHY", customer: "nlh", name: "Lantern Hotel York", siteType: "Hotel (120 rooms)", template: "cooling",
    address: { uprn: "100050617730", building: "The Lantern Hotel", street: "5 Skeldergate Wharf", town: "York", county: "North Yorkshire", postcode: "YO1 6DL", lat: 53.95498, lng: -1.08371 },
    contacts: ["Stefan Novak (Chief Engineer)", "Abbie Rowntree (Duty Manager)"],
    accessPoints: [
      { label: "Goods-in loading bay", north: -30, east: -40, words: "///lemon.carousel.timber", instructions: "Loading bay off the riverside lane, 07:00 to 19:00. Report to the duty manager. Roof plant via the service lift, level 6." },
    ] },
  { key: "lhd", code: "LHD", customer: "nlh", name: "Lantern Hotel Durham", siteType: "Hotel (84 rooms)", template: "cooling",
    address: { uprn: "100110258341", building: "The Lantern Hotel", street: "9 Framwellgate Quay", town: "Durham", county: "County Durham", postcode: "DH1 4FD", lat: 54.77604, lng: -1.57511 },
    contacts: ["Paul Hedley (Maintenance Manager)"],
    accessPoints: [
      { label: "Back-of-house entrance", north: 20, east: -35, words: "///satchel.comet.walnut", instructions: "Back-of-house door by the kitchen extract. Sign in with security. Plant room is basement level -1." },
    ] },
  { key: "cdw", code: "CDW", customer: "clg", name: "Calder Distribution Centre Wakefield", siteType: "Distribution centre", template: "cooling",
    address: { uprn: "910000744681", building: "Calder Distribution Centre", street: "Unit 4, Ridings Gateway", locality: "Calder Grove", town: "Wakefield", county: "West Yorkshire", postcode: "WF2 0RG", lat: 53.71262, lng: -1.53004 },
    contacts: ["Wayne Fozzard (Site Engineer)", "Kelly Barraclough (Shift Manager)"],
    accessPoints: [
      { label: "Gatehouse 2 (contractors)", north: -120, east: 60, words: "///gravel.monsoon.whistle", instructions: "Hi-vis and safety boots mandatory. Collect a contractor pass at Gatehouse 2. Follow the pedestrian walkway to the office block plant room." },
    ] },
  { key: "cdd", code: "CDD", customer: "clg", name: "Calder Distribution Centre Doncaster", siteType: "Distribution centre", template: "cooling",
    address: { uprn: "100050433902", building: "Calder Distribution Centre", street: "Unit 1, Carrfield Park", locality: "Lakeside", town: "Doncaster", county: "South Yorkshire", postcode: "DN4 5TB", lat: 53.51498, lng: -1.08803 },
    contacts: ["Imran Qureshi (Facilities Coordinator)"],
    accessPoints: [
      { label: "Contractor gatehouse", north: -90, east: -45, words: "///hammock.signal.pumpkin", instructions: "Induction video on first visit (10 minutes). HGV yard: stay inside the green walkway." },
    ] },
  { key: "tic", code: "TIC", customer: "tsp", name: "Teesway Innovation Centre", siteType: "Offices and laboratories", template: "cooling",
    address: { uprn: "100110371519", building: "Teesway Innovation Centre", street: "1 Foundry Quay", town: "Middlesbrough", county: "North Yorkshire", postcode: "TS2 1QB", lat: 54.57702, lng: -1.23508 },
    contacts: ["Dr Helen Carver (Estates Lead)"],
    accessPoints: [
      { label: "Service yard", north: -35, east: 28, words: "///falcon.notebook.cider", instructions: "Service yard via barrier on Foundry Quay. Lab areas need a permit; collect from estates." },
    ] },
  { key: "tlb", code: "TLB", customer: "tsp", name: "Teesway Laboratory Building B", siteType: "Laboratories", template: "cooling",
    address: { uprn: "100110482266", building: "Teesway Laboratory Building B", street: "Ferrybridge Close", locality: "Teesdale", town: "Stockton-on-Tees", county: "County Durham", postcode: "TS17 6PE", lat: 54.56503, lng: -1.31497 },
    contacts: ["Arjun Mehta (Lab Facilities Manager)"],
    accessPoints: [
      { label: "Plant room external door", north: 15, east: -42, words: "///parsley.voyage.ember", instructions: "External door on the north elevation. Key from security at the main entrance. Roof chiller via the caged ladder." },
    ] },
];

export interface MakeModel {
  make: string;
  models: string[];
  serialPrefix: string;
}

export const MAKES: Record<AssetType, MakeModel[]> = {
  boiler: [
    { make: "Hallam Thermal", models: ["HT Condense 120", "HT Condense 200"], serialPrefix: "HTC" },
    { make: "Wharfedale Heating", models: ["WH Modulo 150", "WH Modulo 250"], serialPrefix: "WHM" },
  ],
  chiller: [
    { make: "Calder Climate", models: ["CC-AirChill 180", "CC-AirChill 250"], serialPrefix: "CCA" },
    { make: "Tees Air Systems", models: ["TAS Scroll 120"], serialPrefix: "TAS" },
  ],
  pump: [{ make: "Pennine Pumps", models: ["PP Twin 40-120", "PP Single 32-80", "PP Twin 50-160"], serialPrefix: "PNP" }],
  ahu: [
    { make: "Tees Air Systems", models: ["TAS Modular AHU 3.0", "TAS Modular AHU 4.5"], serialPrefix: "TAH" },
    { make: "Calder Climate", models: ["CC Air 2500"], serialPrefix: "CCH" },
  ],
  water_heater: [{ make: "Northstar Water", models: ["NS Direct 300L", "NS Indirect 500L"], serialPrefix: "NSW" }],
  heat_exchanger: [{ make: "Wharfedale Heating", models: ["WH Plate 80"], serialPrefix: "WHP" }],
  pressurisation_unit: [{ make: "Pennine Pumps", models: ["PP Press 2"], serialPrefix: "PNU" }],
};

export interface AssetSlot {
  tag: string;
  type: AssetType;
  name: string;
  location: string;
  sensors: string[];
}

export const ASSET_TEMPLATES: Record<SiteDef["template"], AssetSlot[]> = {
  cooling: [
    { tag: "B-01", type: "boiler", name: "Boiler 1 (lead)", location: "Basement plant room", sensors: ["flow_temp_c", "system_pressure_bar"] },
    { tag: "B-02", type: "boiler", name: "Boiler 2 (lag)", location: "Basement plant room", sensors: ["flow_temp_c", "system_pressure_bar"] },
    { tag: "P-01", type: "pump", name: "LTHW heating pump", location: "Basement plant room", sensors: ["vibration_mm_s"] },
    { tag: "P-02", type: "pump", name: "Chilled water pump", location: "Basement plant room", sensors: ["vibration_mm_s"] },
    { tag: "WH-01", type: "water_heater", name: "Hot water calorifier", location: "Basement plant room", sensors: ["stored_temp_c"] },
    { tag: "AHU-01", type: "ahu", name: "Air handling unit", location: "Roof plant deck", sensors: ["supply_air_temp_c", "filter_dp_pa"] },
    { tag: "CH-01", type: "chiller", name: "Air-cooled chiller", location: "Roof plant deck", sensors: ["chw_flow_temp_c"] },
    { tag: "PU-01", type: "pressurisation_unit", name: "Pressurisation unit", location: "Basement plant room", sensors: [] },
  ],
  heating: [
    { tag: "B-01", type: "boiler", name: "Boiler 1 (lead)", location: "Ground floor plant room", sensors: ["flow_temp_c", "system_pressure_bar"] },
    { tag: "B-02", type: "boiler", name: "Boiler 2 (lag)", location: "Ground floor plant room", sensors: ["flow_temp_c", "system_pressure_bar"] },
    { tag: "P-01", type: "pump", name: "LTHW pump (duty)", location: "Ground floor plant room", sensors: ["vibration_mm_s"] },
    { tag: "P-02", type: "pump", name: "LTHW pump (standby)", location: "Ground floor plant room", sensors: ["vibration_mm_s"] },
    { tag: "WH-01", type: "water_heater", name: "Hot water cylinder", location: "Ground floor plant room", sensors: ["stored_temp_c"] },
    { tag: "AHU-01", type: "ahu", name: "Air handling unit", location: "Roof void", sensors: ["supply_air_temp_c", "filter_dp_pa"] },
    { tag: "HX-01", type: "heat_exchanger", name: "Plate heat exchanger", location: "Ground floor plant room", sensors: [] },
    { tag: "PU-01", type: "pressurisation_unit", name: "Pressurisation unit", location: "Ground floor plant room", sensors: [] },
  ],
};

/** Pipework for the plant-room schematic: [from tag, to tag, medium]. */
export const CONNECTIONS: Record<SiteDef["template"], [string, string, string][]> = {
  cooling: [
    ["B-01", "P-01", "heating_flow"], ["B-02", "P-01", "heating_flow"], ["P-01", "AHU-01", "heating_flow"],
    ["AHU-01", "B-01", "heating_return"], ["AHU-01", "B-02", "heating_return"],
    ["P-01", "WH-01", "dhw_primary_flow"], ["WH-01", "B-01", "dhw_primary_return"], ["PU-01", "B-01", "cold_feed"],
    ["CH-01", "P-02", "chilled_water_flow"], ["P-02", "AHU-01", "chilled_water_flow"], ["AHU-01", "CH-01", "chilled_water_return"],
  ],
  heating: [
    ["B-01", "P-01", "heating_flow"], ["B-02", "P-01", "heating_flow"], ["B-01", "P-02", "heating_flow"], ["B-02", "P-02", "heating_flow"],
    ["P-01", "AHU-01", "heating_flow"], ["P-01", "HX-01", "heating_flow"], ["P-02", "AHU-01", "heating_flow"],
    ["AHU-01", "B-01", "heating_return"], ["HX-01", "B-02", "heating_return"],
    ["P-01", "WH-01", "dhw_primary_flow"], ["WH-01", "B-02", "dhw_primary_return"], ["PU-01", "B-01", "cold_feed"],
  ],
};

export interface PartDef {
  code: string;
  description: string;
  category: string;
  cost: number;
}

export const PARTS: PartDef[] = [
  { code: "NG-BLR-0101", description: "Boiler pressure sensor, 0-4 bar", category: "Boiler", cost: 38.5 },
  { code: "NG-BLR-0102", description: "Ignition electrode kit", category: "Boiler", cost: 22.8 },
  { code: "NG-BLR-0103", description: "Flame sensing probe", category: "Boiler", cost: 27.4 },
  { code: "NG-BLR-0104", description: "Gas valve assembly", category: "Boiler", cost: 186.0 },
  { code: "NG-BLR-0105", description: "Combustion fan assembly", category: "Boiler", cost: 242.0 },
  { code: "NG-BLR-0106", description: "Condensate trap and seal", category: "Boiler", cost: 18.6 },
  { code: "NG-BLR-0107", description: "Boiler control PCB", category: "Boiler", cost: 318.0 },
  { code: "NG-BLR-0108", description: "Automatic air vent, 1/2 in", category: "Boiler", cost: 9.75 },
  { code: "NG-BLR-0109", description: "Flue gasket set", category: "Boiler", cost: 14.2 },
  { code: "NG-PMP-0201", description: "Pump mechanical seal kit, 32 mm", category: "Pump", cost: 64.0 },
  { code: "NG-PMP-0202", description: "Pump bearing set", category: "Pump", cost: 48.5 },
  { code: "NG-PMP-0203", description: "Pump motor, 0.75 kW", category: "Pump", cost: 412.0 },
  { code: "NG-PMP-0204", description: "Pump isolation valve, 2 in", category: "Pump", cost: 56.3 },
  { code: "NG-WTR-0301", description: "Sacrificial anode", category: "Water", cost: 34.9 },
  { code: "NG-WTR-0302", description: "Immersion element, 3 kW", category: "Water", cost: 29.6 },
  { code: "NG-WTR-0303", description: "Thermostatic mixing valve, 22 mm", category: "Water", cost: 88.0 },
  { code: "NG-WTR-0304", description: "Temperature and pressure relief valve", category: "Water", cost: 41.25 },
  { code: "NG-AHU-0401", description: "Panel filter G4, 592 x 592", category: "Air handling", cost: 11.4 },
  { code: "NG-AHU-0402", description: "Bag filter F7, 592 x 592", category: "Air handling", cost: 27.9 },
  { code: "NG-AHU-0403", description: "Fan belt SPA 1250", category: "Air handling", cost: 16.8 },
  { code: "NG-AHU-0404", description: "Damper actuator, 24 V", category: "Air handling", cost: 132.0 },
  { code: "NG-CHL-0501", description: "Refrigerant R32 (per kg)", category: "Refrigeration", cost: 24.0 },
  { code: "NG-CHL-0502", description: "Filter drier, 3/8 in", category: "Refrigeration", cost: 31.5 },
  { code: "NG-CHL-0503", description: "Compressor contactor", category: "Refrigeration", cost: 58.0 },
  { code: "NG-CHL-0504", description: "Electronic expansion valve", category: "Refrigeration", cost: 146.0 },
  { code: "NG-CHL-0505", description: "Scroll compressor, 10 kW", category: "Refrigeration", cost: 2860.0 },
  { code: "NG-HEX-0601", description: "Plate heat exchanger gasket set", category: "Heat exchanger", cost: 365.0 },
  { code: "NG-PRS-0701", description: "Expansion vessel, 18 L", category: "Pressurisation", cost: 72.0 },
  { code: "NG-PRS-0702", description: "Pressurisation unit pump", category: "Pressurisation", cost: 214.0 },
  { code: "NG-ELC-0801", description: "Contactor, 3-pole 25 A", category: "Electrical", cost: 36.5 },
  { code: "NG-ELC-0802", description: "HRC fuse kit", category: "Electrical", cost: 12.4 },
  { code: "NG-GEN-0901", description: "Central heating inhibitor, 1 L", category: "Consumables", cost: 15.8 },
  { code: "NG-GEN-0902", description: "PTFE tape and jointing compound", category: "Consumables", cost: 4.6 },
];

/** Parts carried on every van, with [min, max]. Big-ticket items (compressor, motors, PCBs) come from the trade counter. */
export const VAN_STOCK_PROFILE: Record<string, [number, number]> = {
  "NG-BLR-0101": [1, 3], "NG-BLR-0102": [2, 4], "NG-BLR-0103": [1, 3], "NG-BLR-0106": [2, 4], "NG-BLR-0108": [3, 6],
  "NG-BLR-0109": [3, 6], "NG-PMP-0201": [1, 2], "NG-PMP-0202": [1, 2], "NG-WTR-0302": [1, 2], "NG-WTR-0304": [1, 2],
  "NG-WTR-0301": [1, 2], "NG-AHU-0401": [8, 16], "NG-AHU-0402": [4, 8], "NG-AHU-0403": [1, 3], "NG-CHL-0501": [4, 10],
  "NG-CHL-0502": [1, 2], "NG-CHL-0503": [1, 2], "NG-ELC-0801": [1, 3], "NG-ELC-0802": [2, 5], "NG-GEN-0901": [3, 6],
  "NG-GEN-0902": [4, 10], "NG-PRS-0701": [0, 1],
};

export const LEDGER_ACCOUNTS: [string, string, string][] = [
  ["1100", "Trade debtors", "asset"],
  ["1200", "Bank: current account", "asset"],
  ["1300", "Stock: vans", "asset"],
  ["2100", "Trade creditors", "liability"],
  ["2200", "VAT output", "liability"],
  ["4000", "Sales: reactive works", "income"],
  ["4010", "Sales: planned maintenance", "income"],
  ["5100", "Cost of sales: materials", "expense"],
];

export interface ChecklistItem {
  key: string;
  label: string;
  required: boolean;
}

export const CHECKLIST_TEMPLATES: { code: string; name: string; phase: "pre_journey" | "pre_task" | "post_task"; assetType: AssetType | null; items: ChecklistItem[] }[] = [
  { code: "PJ-GEN", name: "Pre-journey check", phase: "pre_journey", assetType: null, items: [
    { key: "vehicle_walkround", label: "Vehicle walk-round check done", required: true },
    { key: "ppe_present", label: "PPE present and in good condition", required: true },
    { key: "parts_checked", label: "Parts for this job checked against van stock", required: true },
    { key: "fit_for_work", label: "I am fit for work (rested, unimpaired)", required: true },
  ] },
  { code: "PT-GEN", name: "Pre-task safety (general)", phase: "pre_task", assetType: null, items: [
    { key: "dra_complete", label: "Dynamic risk assessment completed", required: true },
    { key: "asbestos_register", label: "Asbestos register viewed for the work area", required: true },
    { key: "permit_to_work", label: "Permit to work obtained where required", required: true },
    { key: "isolation_lockoff", label: "Isolation and lock-off applied and proved dead", required: true },
    { key: "area_segregated", label: "Work area segregated from occupants", required: false },
  ] },
  { code: "PT-GAS", name: "Pre-task safety (gas appliances)", phase: "pre_task", assetType: "boiler", items: [
    { key: "dra_complete", label: "Dynamic risk assessment completed", required: true },
    { key: "asbestos_register", label: "Asbestos register viewed for the work area", required: true },
    { key: "isolation_lockoff", label: "Gas and electrical isolation applied", required: true },
    { key: "tightness_test", label: "Gas tightness test passed", required: true },
    { key: "flue_check", label: "Flue route and terminal inspected", required: true },
    { key: "analyser_calibrated", label: "Flue gas analyser in calibration", required: true },
  ] },
  { code: "PT-WTR", name: "Pre-task safety (hot water and legionella)", phase: "pre_task", assetType: "water_heater", items: [
    { key: "dra_complete", label: "Dynamic risk assessment completed", required: true },
    { key: "asbestos_register", label: "Asbestos register viewed for the work area", required: true },
    { key: "aerosol_ppe", label: "Aerosol PPE (FFP3) worn for draining or flushing", required: true },
    { key: "isolation_lockoff", label: "Isolation and lock-off applied", required: true },
    { key: "scald_risk", label: "Scald risk controls in place", required: true },
  ] },
  { code: "PT-REF", name: "Pre-task safety (refrigeration)", phase: "pre_task", assetType: "chiller", items: [
    { key: "dra_complete", label: "Dynamic risk assessment completed", required: true },
    { key: "asbestos_register", label: "Asbestos register viewed for the work area", required: true },
    { key: "fgas_cert", label: "F-Gas certificate valid for this refrigerant", required: true },
    { key: "leak_detector", label: "Leak detector tested", required: true },
    { key: "recovery_cylinder", label: "Recovery cylinder available and in date", required: true },
    { key: "isolation_lockoff", label: "Electrical isolation and lock-off applied", required: true },
  ] },
  { code: "PT-AHU", name: "Pre-task safety (air handling)", phase: "pre_task", assetType: "ahu", items: [
    { key: "dra_complete", label: "Dynamic risk assessment completed", required: true },
    { key: "asbestos_register", label: "Asbestos register viewed for the work area", required: true },
    { key: "isolation_lockoff", label: "Fan isolated, locked off and run-down confirmed", required: true },
    { key: "work_at_height", label: "Work at height assessed (roof or void access)", required: true },
  ] },
  { code: "PO-GEN", name: "Post-task check", phase: "post_task", assetType: null, items: [
    { key: "system_restored", label: "System restored and tested in operation", required: true },
    { key: "area_clean", label: "Work area left clean and safe", required: true },
    { key: "waste_removed", label: "Waste and old parts removed", required: true },
    { key: "customer_informed", label: "Customer informed of the outcome", required: true },
    { key: "asset_label", label: "Asset QR label present and readable", required: false },
  ] },
];

export const SETTINGS: { key: string; value: unknown; description: string }[] = [
  { key: "invoice_approval_limit_gbp", value: 5000, description: "Invoices with a net total above this need a second approver (finance)." },
  { key: "vat_rate", value: 0.2, description: "Standard UK VAT rate applied to invoices." },
  { key: "engineer_cost_rate_gbp_per_hour", value: 38, description: "Assumed internal cost of an engineer hour (wages, van, overheads), used for the cost of repeat visits." },
  { key: "arrival_geofence_m", value: 150, description: "An arrival must be recorded within this distance of a site access point." },
  { key: "company", value: { name: "Northgate FM", note: "Fictional company used for the investor prototype" }, description: "Operating company." },
];

export interface LibraryDoc {
  code: string;
  assetType: AssetType;
  appliesTo: "reactive" | "planned" | "any";
  title: string;
  summary: string;
  steps: string[];
  safety: string[];
}

/** Northgate FM's own procedures (written for the prototype, not copied from any manufacturer manual). */
export const LIBRARY: LibraryDoc[] = [
  { code: "LIB-BLR-01", assetType: "boiler", appliesTo: "reactive", title: "Boiler lockout and low system pressure: fault finding", summary: "Find why a commercial condensing boiler has locked out, restore safe operation and stop the pressure loss coming back.", steps: [
    "Read the lockout code on the boiler display and the BMS alarm log. Note both.",
    "Check system pressure at the boiler and at the pressurisation unit. Below 0.8 bar points to water loss.",
    "Walk the plant room for leaks: pump seals, valve glands, automatic air vents, the PRV discharge and tundish.",
    "Check the expansion vessel pre-charge with the system isolated and drained down to zero.",
    "Replace a faulty pressure sensor or a leaking air vent. Re-pressurise to 1.5 bar cold.",
    "Reset the lockout, prove ignition, and run a combustion analysis. Record the flue gas readings.",
    "Watch the pressure for 15 minutes under load. Record the final reading.",
  ], safety: ["Gas work only by a Gas Safe registered engineer.", "Hot surfaces and pressurised water: isolate and cool before opening the system."] },
  { code: "LIB-BLR-02", assetType: "boiler", appliesTo: "planned", title: "Commercial boiler service and combustion analysis", summary: "Annual and six-monthly service routine for a condensing boiler.", steps: [
    "Isolate gas and electricity. Prove it is safe.", "Inspect the burner, electrodes and heat exchanger. Clean as needed.",
    "Clean the condensate trap and check the condensate route.", "Replace flue gaskets where disturbed.",
    "Gas tightness test, then re-commission.", "Combustion analysis at high and low fire. Record CO, CO2 and the ratio.",
    "Check controls, the interlocks and the safety shutdown.",
  ], safety: ["Gas Safe registration required.", "Confirm the flue route is intact before firing."] },
  { code: "LIB-PMP-01", assetType: "pump", appliesTo: "any", title: "Circulating pump: noise, vibration and seal replacement", summary: "Diagnose bearing wear and seal leaks on in-line and twin-head pumps.", steps: [
    "Swap duty to the standby pump (twin-head) or isolate the pump valves.", "Measure vibration at the motor bearing housing. Above 4.5 mm/s suggests bearing wear.",
    "Electrically isolate and lock off. Drain the pump body.", "Remove the motor and impeller. Inspect the bearings and mechanical seal faces.",
    "Fit the new bearing set and mechanical seal kit. Check the impeller clearances.", "Refill, vent, restore power and check rotation.",
    "Re-measure vibration and record before and after values.",
  ], safety: ["Lock-off and prove dead before removing the motor.", "Hot water: allow the system to cool and drain fully."] },
  { code: "LIB-WTR-01", assetType: "water_heater", appliesTo: "planned", title: "Legionella temperature check and calorifier flush", summary: "Quarterly checks under HSG274 Part 2 for stored hot water.", steps: [
    "Record the stored temperature at the calorifier (target 60 C or above).", "Record the return temperature (target 50 C or above, or 55 C in healthcare).",
    "Run the sentinel outlets. Hot must reach 50 C within one minute.", "Flush the calorifier drain until it runs clear. Note any sediment.",
    "Check the TMVs at the sentinel outlets.", "Update the site logbook and report anything out of range.",
  ], safety: ["Wear FFP3 if aerosols are likely when flushing.", "Scald risk at 60 C: use the drain hose and protect others."] },
  { code: "LIB-WTR-02", assetType: "water_heater", appliesTo: "reactive", title: "Low hot water temperature: fault finding", summary: "Restore stored temperature and protect legionella control.", steps: [
    "Confirm the stored and return temperatures.", "Check the primary flow from the boilers and the calorifier pump.",
    "Test the immersion element resistance and thermostat.", "Replace failed components. Heat to 60 C and hold.",
    "Carry out a pasteurisation cycle if below 50 C for more than 24 hours, then sample if the site needs it.",
  ], safety: ["Scald risk at the drain and outlets.", "Isolate electrical supplies to immersion elements."] },
  { code: "LIB-AHU-01", assetType: "ahu", appliesTo: "any", title: "AHU filter change and belt check", summary: "Quarterly filter change, belt tension and general inspection.", steps: [
    "Record the filter differential pressure before the change.", "Isolate the fan, lock off and wait for run-down.",
    "Replace the G4 panel filters and the F7 bag filters, if due. Bag the old filters.", "Check belt tension and wear. Replace if glazed or cracked.",
    "Inspect the coils and drain tray, and clear the condensate drain.", "Restart the fan and record the new filter pressure drop.",
  ], safety: ["Work at height: use the site's fixed access or a podium.", "Rotating parts: the fan must be fully stopped and locked off."] },
  { code: "LIB-CHL-01", assetType: "chiller", appliesTo: "any", title: "Air-cooled chiller: leak check and fault finding", summary: "F-Gas leak check and common trip faults.", steps: [
    "Check the alarm history on the controller.", "Leak check every joint with a calibrated detector, and log it under the F-Gas Regulation.",
    "Check suction and discharge pressures against design.", "Check the condenser coils and fans.",
    "Recover, repair, pressure test and evacuate before recharging.", "Record the refrigerant added and recovered in the F-Gas log.",
  ], safety: ["F-Gas Category 1 certification required.", "Refrigerant burns: gloves and eye protection."] },
  { code: "LIB-PRS-01", assetType: "pressurisation_unit", appliesTo: "any", title: "Pressurisation unit and expansion vessel check", summary: "Make sure the sealed system holds its working pressure.", steps: [
    "Record the system cold fill pressure and the unit's cut-in and cut-out settings.", "Check the unit's run log for frequent starts (a sign of a leak).",
    "Isolate and check the expansion vessel pre-charge.", "Test the low-pressure alarm and the boiler interlock.",
    "Re-pressurise and record the final settings.",
  ], safety: ["Stored pressure: isolate and vent before testing the vessel."] },
  { code: "LIB-HEX-01", assetType: "heat_exchanger", appliesTo: "any", title: "Plate heat exchanger inspection", summary: "Annual inspection of the plate heat exchanger.", steps: [
    "Record the primary and secondary temperatures across the unit.", "Inspect for weeping at the plate pack.",
    "Check the tightening dimension against the nameplate.", "Re-gasket if leaking (book a planned shutdown).",
  ], safety: ["Isolate both circuits and allow them to cool."] },
];

// ------------------------------------------------------------------ Building view (Prompt 6)

export type SystemName = "heating" | "water_hygiene" | "electrical" | "fire" | "fabric";
export type BuildingType = "valve" | "heating_zone" | "dhw_outlet" | "distribution_board" | "emergency_lighting" | "fire_alarm_panel" | "fire_doors" | "roof" | "windows";

/** Expected life (years) and typical replacement cost (GBP) per asset type: used by the health score and 5-year forecast. */
export const LIFECYCLE: Record<AssetType | BuildingType, { system: SystemName; life: number; cost: number }> = {
  boiler: { system: "heating", life: 20, cost: 18000 },
  chiller: { system: "heating", life: 20, cost: 45000 },
  pump: { system: "heating", life: 15, cost: 3200 },
  ahu: { system: "heating", life: 25, cost: 28000 },
  heat_exchanger: { system: "heating", life: 20, cost: 6500 },
  pressurisation_unit: { system: "heating", life: 15, cost: 2800 },
  water_heater: { system: "water_hygiene", life: 20, cost: 9500 },
  valve: { system: "heating", life: 15, cost: 650 },
  heating_zone: { system: "heating", life: 25, cost: 12000 },
  dhw_outlet: { system: "water_hygiene", life: 15, cost: 180 },
  distribution_board: { system: "electrical", life: 25, cost: 4500 },
  emergency_lighting: { system: "electrical", life: 15, cost: 6800 },
  fire_alarm_panel: { system: "fire", life: 15, cost: 5200 },
  fire_doors: { system: "fire", life: 25, cost: 14000 },
  roof: { system: "fabric", life: 30, cost: 60000 },
  windows: { system: "fabric", life: 30, cost: 38000 },
};

export interface BuildingSlot {
  tag: string;
  type: BuildingType;
  name: (zoneNames: [string, string]) => string;
  location: string;
  assetClass: "distribution" | "building";
  sensors: string[];
  yearRange: [number, number];
  make: string;
  model: string;
}

export const BUILDING_TEMPLATE: BuildingSlot[] = [
  { tag: "V-01", type: "valve", name: (z) => `Zone valve: ${z[0]}`, location: "Plant room manifold", assetClass: "distribution", sensors: [], yearRange: [2010, 2022], make: "Pennine Controls", model: "PC Motorised 2-port 28 mm" },
  { tag: "V-02", type: "valve", name: (z) => `Zone valve: ${z[1]}`, location: "Plant room manifold", assetClass: "distribution", sensors: [], yearRange: [2010, 2022], make: "Pennine Controls", model: "PC Motorised 2-port 28 mm" },
  { tag: "Z-01", type: "heating_zone", name: (z) => z[0], location: "Ground floor", assetClass: "distribution", sensors: ["zone_temp_c"], yearRange: [2002, 2018], make: "Various", model: "Radiators and pipework" },
  { tag: "Z-02", type: "heating_zone", name: (z) => z[1], location: "First floor", assetClass: "distribution", sensors: ["zone_temp_c"], yearRange: [2002, 2018], make: "Various", model: "Radiators and pipework" },
  { tag: "O-01", type: "dhw_outlet", name: () => "Sentinel outlet: nearest (staff kitchen)", location: "Ground floor", assetClass: "distribution", sensors: ["outlet_temp_c"], yearRange: [2012, 2023], make: "Wharfedale Sanitary", model: "TMV3 basin mixer" },
  { tag: "O-02", type: "dhw_outlet", name: () => "Sentinel outlet: furthest (first floor WC)", location: "First floor", assetClass: "distribution", sensors: ["outlet_temp_c"], yearRange: [2012, 2023], make: "Wharfedale Sanitary", model: "TMV3 basin mixer" },
  { tag: "DB-01", type: "distribution_board", name: () => "Main distribution board", location: "Electrical intake room", assetClass: "building", sensors: [], yearRange: [1998, 2020], make: "Calder Electrical", model: "CE 3-phase 24-way TP&N" },
  { tag: "EL-01", type: "emergency_lighting", name: () => "Emergency lighting system", location: "Throughout", assetClass: "building", sensors: [], yearRange: [2006, 2021], make: "Tees Safety Lighting", model: "TSL self-test LED" },
  { tag: "FA-01", type: "fire_alarm_panel", name: () => "Fire alarm panel", location: "Main entrance", assetClass: "building", sensors: [], yearRange: [2008, 2022], make: "Northstar Fire", model: "NF 4-loop addressable" },
  { tag: "FD-01", type: "fire_doors", name: () => "Fire doors (full set)", location: "Throughout", assetClass: "building", sensors: [], yearRange: [1995, 2019], make: "Various", model: "FD30S door sets" },
  { tag: "RF-01", type: "roof", name: () => "Roof covering", location: "Roof", assetClass: "building", sensors: [], yearRange: [1992, 2017], make: "Various", model: "Single-ply membrane" },
  { tag: "WN-01", type: "windows", name: () => "Windows", location: "Envelope", assetClass: "building", sensors: [], yearRange: [1994, 2016], make: "Various", model: "Double-glazed aluminium" },
];

/** Pipework added for the Building schematic: zone valves to zones, cylinder to outlets. */
export const BUILDING_CONNECTIONS: Record<SiteDef["template"], [string, string, string][]> = {
  cooling: [["P-01", "V-01", "heating_flow"], ["P-01", "V-02", "heating_flow"], ["V-01", "Z-01", "heating_flow"], ["V-02", "Z-02", "heating_flow"],
    ["Z-01", "B-01", "heating_return"], ["Z-02", "B-02", "heating_return"], ["WH-01", "O-01", "dhw_flow"], ["WH-01", "O-02", "dhw_flow"]],
  heating: [["P-01", "V-01", "heating_flow"], ["P-01", "V-02", "heating_flow"], ["P-02", "V-01", "heating_flow"], ["P-02", "V-02", "heating_flow"],
    ["V-01", "Z-01", "heating_flow"], ["V-02", "Z-02", "heating_flow"], ["Z-01", "B-01", "heating_return"], ["Z-02", "B-02", "heating_return"],
    ["WH-01", "O-01", "dhw_flow"], ["WH-01", "O-02", "dhw_flow"]],
};

export const ZONE_NAMES: Record<string, [string, string]> = {
  "GP surgery": ["Ground floor: reception and consulting rooms", "First floor: treatment and admin"],
  "Health centre": ["Ground floor: clinics", "First floor: offices"],
  "Secondary school": ["Teaching block A", "Sports hall and changing"],
  "Primary school": ["Classrooms", "Hall and kitchen"],
  "Care home": ["Ground floor: lounges and dining", "First floor: residents' rooms"],
  "Hotel (120 rooms)": ["Public areas and restaurant", "Guest bedroom floors"],
  "Hotel (84 rooms)": ["Public areas and restaurant", "Guest bedroom floors"],
  "Distribution centre": ["Office block", "Goods-in and welfare"],
  "Offices and laboratories": ["Offices", "Laboratories"],
  Laboratories: ["Laboratories", "Write-up offices"],
};

export const CERTIFICATES: { type: string; system: SystemName; months: number; cost: number; provider: string; needs?: AssetType }[] = [
  { type: "gas_safety", system: "heating", months: 12, cost: 120, provider: "Northgate FM (in-house, Gas Safe)" },
  { type: "fgas_leak_check", system: "heating", months: 12, cost: 150, provider: "Northgate FM (in-house, F-Gas)", needs: "chiller" },
  { type: "legionella_risk_assessment", system: "water_hygiene", months: 24, cost: 380, provider: "Aire Water Hygiene Ltd" },
  { type: "eicr", system: "electrical", months: 60, cost: 650, provider: "Ridings Electrical Testing Ltd" },
  { type: "emergency_lighting_test", system: "electrical", months: 12, cost: 180, provider: "Ridings Electrical Testing Ltd" },
  { type: "fire_alarm_service", system: "fire", months: 6, cost: 240, provider: "Northstar Fire Services" },
  { type: "fire_risk_assessment", system: "fire", months: 12, cost: 450, provider: "Pennine Fire Safety Consultants" },
  { type: "asbestos_survey", system: "fabric", months: 12, cost: 320, provider: "Tees Asbestos Surveys Ltd" },
];
