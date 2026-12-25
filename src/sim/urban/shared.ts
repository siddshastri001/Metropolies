/** Shared lightweight types used across urban-sim submodules (avoids runtime cycles). */
import type { BuildingCategory } from '../../core/types';

/** A building placed on the road graph, used for trip generation weights. */
export interface TripAnchor {
  nodeId: number;
  buildingId: string;
  weight: number;
  category: BuildingCategory;
}

export interface SectorJobs {
  industrial: number;
  commercial: number;
  office: number;
  other: number;
}

/** Aggregate city figures recomputed by citizens.ts (also persisted into state.citizens). */
export interface CitizenAggregate {
  population: number;
  households: number;
  /** Adults able to work (labor force). */
  workforce: number;
  laborForce: number;
  employed: number;
  unemployed: number;
  students: number;
  averageHappiness: number;
  averageIncome: number;
  tourists: number;
  ageGroups: { children: number; adults: number; seniors: number };
  jobsTotal: number;
  jobsFilled: number;
  jobsBySector: SectorJobs;
  eduCapacity: number;
  schoolDemand: number;
  hotelRooms: number;
  attractions: number;
  healthCapacity: number;
  eduAttainment: number;
}

export function emptyAggregate(): CitizenAggregate {
  return {
    population: 0,
    households: 0,
    workforce: 0,
    laborForce: 0,
    employed: 0,
    unemployed: 0,
    students: 0,
    averageHappiness: 0,
    averageIncome: 0,
    tourists: 0,
    ageGroups: { children: 0, adults: 0, seniors: 0 },
    jobsTotal: 0,
    jobsFilled: 0,
    jobsBySector: { industrial: 0, commercial: 0, office: 0, other: 0 },
    eduCapacity: 0,
    schoolDemand: 0,
    hotelRooms: 0,
    attractions: 0,
    healthCapacity: 0,
    eduAttainment: 0,
  };
}
