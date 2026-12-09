import { findBuildingsWithSpots, findCategories } from '../models/lookup.model.js';

export async function getLocations(req, res) {
  res.json(await findBuildingsWithSpots());
}

export async function getCategories(req, res) {
  res.json(await findCategories());
}
