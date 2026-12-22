import { latLngToCell, gridDisk, polygonToCells } from 'h3-js';
import { config } from './config';

export function latLngToH3(lat: number, lng: number, res: number = config.h3Resolution): string {
  return latLngToCell(lat, lng, res);
}

export function getNeighborCells(h3Index: string, k: number = 1): string[] {
  return gridDisk(h3Index, k);
}

export function bboxToH3Cells(
  minLat: number,
  minLng: number,
  maxLat: number,
  maxLng: number,
  res: number = config.h3Resolution
): string[] {
  const polygon = [
    [minLat, minLng],
    [minLat, maxLng],
    [maxLat, maxLng],
    [maxLat, minLng],
    [minLat, minLng],
  ];
  return polygonToCells(polygon, res);
}

