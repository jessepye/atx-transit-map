import type { SkySpecification, StyleSpecification } from 'maplibre-gl';

/*
 * The base map, in colours close to Google Maps' so it's instantly familiar. The difference is
 * the hierarchy: Google draws highways as the darkest lines on the map. Here every road stays
 * pale, and buses and trains get the strong colours.
 */
const LAND = '#f5f5f5', WATER = '#90daee', PARK = '#d3f8e2', WOOD = '#c3f1d5', ROAD = '#dce3ea', HIGHWAY = '#c8d4e0', BUILDING = '#e8e9ed';
const LABEL = '#5e6b77', PLACE = '#3c4043', WATER_LABEL = '#2a8aa8', HALO = '#ffffff';
const DRAWN = 'transportation';

export const baseStyle: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: { base: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  light: { anchor: 'map', color: '#ffffff', intensity: 0.2, position: [1.3, 225, 40] },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': LAND } },
    { id: 'cover', type: 'fill', source: 'base', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass']]], paint: { 'fill-color': ['match', ['get', 'class'], 'wood', WOOD, PARK], 'fill-opacity': 0.55 } },
    { id: 'park', type: 'fill', source: 'base', 'source-layer': 'park', paint: { 'fill-color': PARK, 'fill-opacity': 0.9 } },
    { id: 'water', type: 'fill', source: 'base', 'source-layer': 'water', paint: { 'fill-color': WATER } },
    { id: 'creek', type: 'line', source: 'base', 'source-layer': 'waterway', minzoom: 11, paint: { 'line-color': WATER, 'line-width': 1.2 } },
    { id: 'road-minor', type: 'line', source: 'base', 'source-layer': DRAWN, minzoom: 12.5, filter: ['in', ['get', 'class'], ['literal', ['minor', 'tertiary', 'service']]], paint: { 'line-color': ROAD, 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 12.5, 0.4, 18, 14] } },
    { id: 'road-major', type: 'line', source: 'base', 'source-layer': DRAWN, filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['match', ['get', 'class'], ['motorway', 'trunk'], HIGHWAY, ROAD], 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 9, 0.8, 18, 24] } },
    { id: 'building', type: 'fill', source: 'base', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': BUILDING, 'fill-outline-color': '#dadce0' } },
  ],
};

export const sky: SkySpecification = { 'sky-color': '#7fb6ee', 'horizon-color': '#e4f1fb', 'fog-color': '#eef4f8', 'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.6, 'atmosphere-blend': 0 };

/** Added after the transit lines, so names stay readable on top of them. */
export const labelLayers: any[] = [
  { id: 'road-name', type: 'symbol', source: 'base', 'source-layer': 'transportation_name', minzoom: 14.5, layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'symbol-spacing': 420 }, paint: { 'text-color': LABEL, 'text-halo-color': HALO, 'text-halo-width': 1.6 } },
  { id: 'water-name', type: 'symbol', source: 'base', 'source-layer': 'water_name', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Italic'], 'text-size': 12 }, paint: { 'text-color': WATER_LABEL, 'text-halo-color': '#c9eef7', 'text-halo-width': 1 } },
  { id: 'hood', type: 'symbol', source: 'base', 'source-layer': 'place', minzoom: 11.5, maxzoom: 15.5, filter: ['in', ['get', 'class'], ['literal', ['neighbourhood', 'suburb', 'quarter']]], layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-max-width': 7, 'text-padding': 12 }, paint: { 'text-color': LABEL, 'text-halo-color': HALO, 'text-halo-width': 1.6 } },
  { id: 'city', type: 'symbol', source: 'base', 'source-layer': 'place', maxzoom: 11.4, filter: ['in', ['get', 'class'], ['literal', ['city', 'town']]], layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': ['match', ['get', 'class'], 'city', 17, 12.5] }, paint: { 'text-color': PLACE, 'text-halo-color': HALO, 'text-halo-width': 1.8 } },
];

/** See-through enough that a bus behind a tower is still a bus you can find. */
export const buildings3d: any = {
  id: 'building-3d', type: 'fill-extrusion', source: 'base', 'source-layer': 'building', minzoom: 13, layout: { visibility: 'none' },
  paint: { 'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 5], 0, '#eceef1', 60, '#e3e7ec', 200, '#cfd9e4'], 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.7 },
};
