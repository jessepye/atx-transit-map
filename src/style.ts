import type { StyleSpecification } from 'maplibre-gl';

/*
 * The base map, drawn so transit is the loudest thing on it. Roads are only a shade lighter
 * than the land. The palette is the violet dusk Austin gets called the "Violet Crown" for.
 */
const LAND = '#e6e1ee', WATER = '#a5bbe0', PARK = '#cfdccd', ROAD = '#f5f3f9', BUILDING = '#d8d1e4', INK = '#4a3b61';

export const baseStyle: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: { base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  light: { anchor: 'viewport', color: '#ffffff', intensity: 0.35, position: [1.2, 210, 35] },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': LAND } },
    { id: 'cover', type: 'fill', source: 'base', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass']]], paint: { 'fill-color': PARK, 'fill-opacity': 0.45 } },
    { id: 'park', type: 'fill', source: 'base', 'source-layer': 'park', paint: { 'fill-color': PARK, 'fill-opacity': 0.8 } },
    { id: 'water', type: 'fill', source: 'base', 'source-layer': 'water', paint: { 'fill-color': WATER } },
    { id: 'creek', type: 'line', source: 'base', 'source-layer': 'waterway', minzoom: 11, paint: { 'line-color': WATER, 'line-width': 1.2 } },
    { id: 'road-minor', type: 'line', source: 'base', 'source-layer': 'transportation', minzoom: 12.5, filter: ['in', ['get', 'class'], ['literal', ['minor', 'tertiary', 'service']]], paint: { 'line-color': ROAD, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 12.5, 0.4, 18, 14] } },
    { id: 'road-major', type: 'line', source: 'base', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ROAD, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 9, 0.8, 18, 24] } },
    { id: 'building', type: 'fill', source: 'base', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': BUILDING, 'fill-opacity': 0.6 } },
  ],
};

/** Added after the transit lines, so names stay readable on top of them. */
export const labelLayers: any[] = [
  { id: 'road-name', type: 'symbol', source: 'base', 'source-layer': 'transportation_name', minzoom: 14.5, layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'symbol-spacing': 420 }, paint: { 'text-color': INK, 'text-halo-color': LAND, 'text-halo-width': 1.4 } },
  { id: 'water-name', type: 'symbol', source: 'base', 'source-layer': 'water_name', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Italic'], 'text-size': 12 }, paint: { 'text-color': '#4c669c', 'text-halo-color': WATER, 'text-halo-width': 1 } },
  { id: 'hood', type: 'symbol', source: 'base', 'source-layer': 'place', minzoom: 11.5, maxzoom: 15.5, filter: ['in', ['get', 'class'], ['literal', ['neighbourhood', 'suburb', 'quarter']]], layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-max-width': 7, 'text-padding': 12 }, paint: { 'text-color': INK, 'text-halo-color': LAND, 'text-halo-width': 1.6 } },
  { id: 'city', type: 'symbol', source: 'base', 'source-layer': 'place', maxzoom: 11.4, filter: ['in', ['get', 'class'], ['literal', ['city', 'town']]], layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': ['match', ['get', 'class'], 'city', 17, 12.5] }, paint: { 'text-color': '#2b1a40', 'text-halo-color': LAND, 'text-halo-width': 1.8 } },
];

export const buildings3d: any = {
  id: 'building-3d', type: 'fill-extrusion', source: 'base', 'source-layer': 'building', minzoom: 13, layout: { visibility: 'none' },
  paint: { 'fill-extrusion-color': BUILDING, 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.55 },
};
