import type { ServiceLayer, ServiceType } from './types.ts';

/** Background maps of the cantons that publish one, and of the whole country for the others. */
export interface Background extends ServiceLayer {
  photo: boolean;
}
const map = (owner: string, title: string, service: ServiceType, url: string, name: string, photo = false): Background =>
  ({ owner, title, service, url, name, photo, bbox: null, legend: null });

const SWISSTOPO = 'https://wmts.geo.admin.ch/EPSG/3857/1.0.0/WMTSCapabilities.xml';
const GEOPORTAL = 'https://www.geoportal.ch/services/wms/';
const BASEL = 'https://wmts.geo.bs.ch/EPSG/3857/1.0.0/WMTSCapabilities.xml';
const BASELLAND = 'https://tile.geoview.bl.ch/1.0.0/WMTSCapabilities.xml';
const SOLOTHURN = 'https://geo.so.ch/api/wmts/1.0.0/WMTSCapabilities.xml';
const SCHWYZ = 'https://map.geo.sz.ch/tiles/1.0.0/WMTSCapabilities.xml';
const TICINO = 'https://wmts.geo.ti.ch/wmts/1.0.0/WMTSCapabilities.xml';
const VAUD = 'https://wmts.asit-asso.ch/wmts?SERVICE=WMTS&REQUEST=GetCapabilities';
const ZUG = 'https://services.geo.zg.ch/tc/wmts/1.0.0/WMTSCapabilities.xml';
const NEUCHATEL = 'https://sitn.ne.ch/services/wmts?SERVICE=WMTS&REQUEST=GetCapabilities';

export const BACKGROUNDS: Background[] = [
  map('Bund', 'Landeskarte farbig', 'WMTS', SWISSTOPO, 'ch.swisstopo.pixelkarte-farbe'),
  map('Bund', 'Landeskarte grau', 'WMTS', SWISSTOPO, 'ch.swisstopo.pixelkarte-grau'),
  map('Bund', 'Luftbild SWISSIMAGE', 'WMTS', SWISSTOPO, 'ch.swisstopo.swissimage', true),
  ...(['ai', 'ar'] as const).flatMap((c) => [
    map(`KT_${c.toUpperCase()}`, 'Ortsplan', 'WMS', `${GEOPORTAL}kt${c}`, 'ch.geoportal.basiskarten_bodenbedeckung_bilddaten.34.0.ortsplan_gde'),
    map(`KT_${c.toUpperCase()}`, 'Orthofoto', 'WMS', `${GEOPORTAL}kt${c}`, 'ch.geoportal.basiskarten_bodenbedeckung_bilddaten.162.0.orthofoto', true),
  ]),
  map('KT_BL', 'Grundkarte farbig', 'WMTS', BASELLAND, 'grundkarte_farbig'),
  map('KT_BL', 'Grundkarte grau', 'WMTS', BASELLAND, 'grundkarte_sw'),
  map('KT_BL', 'Orthofoto', 'WMTS', BASELLAND, 'orthophoto_agi', true),
  map('KT_BS', 'Stadtplan farbig', 'WMTS', BASEL, 'Stadtplan_farbig'),
  map('KT_BS', 'Stadtplan grau', 'WMTS', BASEL, 'Stadtplan_grau'),
  map('KT_BS', 'Orthofoto', 'WMTS', BASEL, 'OF_OrthofotoAktuell', true),
  map('KT_FR', 'Orthophoto 2016', 'WMS', 'https://maps.fr.ch/ags/services/OpenData_Raster/Orthophoto_technique_LIDAR_2016/MapServer/WMSServer', '0', true),
  map('KT_GE', 'Orthophoto 2025', 'WMS', 'https://raster.sitg.ge.ch/arcgis/services/IMAGE_AERIENNE_ORTHO_TRUE_2025_06/MapServer/WMSServer', '0', true),
  map('KT_GL', 'Hintergrundkarte Situation', 'WMS', 'https://map.geo.gl.ch/ows/mainmap', 'ch.gl.basemaps.av-bgmap_situation-color'),
  map('KT_GL', 'Orthofoto 2019', 'WMS', 'https://map.geo.gl.ch/ows/mainmap', 'ch.gl.imagery.orthofoto2019', true),
  map('KT_GR', 'Basisplan farbig', 'WMS', 'https://wms.geo.gr.ch/basisplan', 'Basisplan_farbig'),
  map('KT_GR', 'Basisplan grau', 'WMS', 'https://wms.geo.gr.ch/basisplan', 'Basisplan_grau'),
  map('KT_JU', 'Mensuration officielle', 'WMTS', 'https://geo.jura.ch/tiles/1.0.0/WMTSCapabilities.xml', 'sdt_01_03_mensuration_officielle'),
  map('KT_LU', 'Orthofoto 2023', 'WMTS', 'https://public.geo.lu.ch/ogd/rest/services/managed/OF23HI08_DS_V1_IM/ImageServer/WMTS/1.0.0/WMTSCapabilities.xml', 'managed_OF23HI08_DS_V1_IM', true),
  map('KT_NE', 'Plan de ville', 'WMTS', NEUCHATEL, 'plan_ville'),
  map('KT_NE', 'Fonds de plan gris', 'WMTS', NEUCHATEL, 'plan_gris'),
  map('KT_NE', 'Orthophoto et plan', 'WMTS', NEUCHATEL, 'mixte', true),
  map('KT_NW', 'Basisplan', 'WMS', 'https://www.gis-daten.ch/wms/nw/service', 'ch.nw.basisplan-av'),
  map('KT_OW', 'Basisplan', 'WMS', 'https://www.gis-daten.ch/wms/ow/service', 'ch.ow.basisplan-av'),
  map('KT_SG', 'Luftbild SWISSIMAGE', 'WMS', 'https://services.geo.sg.ch/wss/service/SG00155_WMS/guest', 'SWISSIMAGE', true),
  map('KT_SH', 'Luftbild 2013', 'WMS', 'https://wms.geo.sh.ch/raster', 'Luftbild_2013', true),
  map('KT_SO', 'Hintergrundkarte farbig', 'WMTS', SOLOTHURN, 'ch.so.agi.hintergrundkarte_farbig'),
  map('KT_SO', 'Hintergrundkarte schwarz-weiss', 'WMTS', SOLOTHURN, 'ch.so.agi.hintergrundkarte_sw'),
  map('KT_SO', 'Orthofoto', 'WMTS', SOLOTHURN, 'ch.so.agi.hintergrundkarte_ortho', true),
  map('KT_SZ', 'Ortsplan farbig', 'WMTS', SCHWYZ, 'ch_sz_avg_ortsplan_farbig'),
  map('KT_SZ', 'Basisplan grau', 'WMTS', SCHWYZ, 'ch_sz_a039_basisplan_grau'),
  map('KT_TG', 'Basisplan farbig', 'WMS', 'https://ows.geo.tg.ch/geofy_access_proxy/basisplanf', 'Basisplan_farbig'),
  map('KT_TG', 'Basisplan schwarz-weiss', 'WMS', 'https://ows.geo.tg.ch/geofy_access_proxy/basisplansw', 'Basisplan_sw'),
  map('KT_TG', 'Orthofoto 2017', 'WMS', 'https://ows-raster.geo.tg.ch/geofy_access_proxy/orthofoto2017', 'Orthofoto2017', true),
  map('KT_TI', 'Piano di base a colori', 'WMTS', TICINO, 'ch_052_1_v24_0_piano_base_mu_ch_colore'),
  map('KT_UR', 'Grundbuchplan farbig', 'WMS', 'https://geo.ur.ch/wms', 'basemaps:basemap_av_farbe'),
  map('KT_VD', 'Fond ASIT couleur', 'WMTS', VAUD, 'asitvd.fond_couleur'),
  map('KT_VD', 'Fond ASIT gris', 'WMTS', VAUD, 'asitvd.fond_gris'),
  map('KT_ZG', 'Basisplan farbig', 'WMTS', ZUG, 'zg.basisplan-farbig'),
  map('KT_ZG', 'Basisplan grau', 'WMTS', ZUG, 'zg.basisplan-grau'),
  map('KT_ZG', 'Orthofoto', 'WMTS', ZUG, 'zg.orthofoto', true),
  map('KT_ZH', 'Amtliche Vermessung farbig', 'WMS', 'https://wms.zh.ch/AVfarbigZHWMS', 'AVfarbigZHWMS'),
  map('KT_ZH', 'Orthofoto', 'WMS', 'https://wms.zh.ch/OrthoZHWMS', 'ortho', true),
];
export const backgroundId = (b: ServiceLayer) => `${b.owner}/${b.title}`;
