import { ShaderChunk } from 'three';
import { replaceHook } from './materialPatches.ts';

/**
 * The point light's slot inside the rolled loop. A per-slot term reads it where three's unrolled body read
 * `UNROLLED_LOOP_INDEX`, so slot-aligned data (`LightPool`'s partition, capsule rows, reach grids) keeps its index.
 */
export const POINT_SLOT = 'pointSlot';

const LIGHTS_FRAGMENT_BEGIN = '#include <lights_fragment_begin>';
/** Where per-slot terms go: after the light's own colour and before its cube shadow, as in three's body. */
const SLOT_TERMS = '/* point slot terms */';

/**
 * Three's point-light section as its build ships it, blank lines stripped. This module owns it: a three upgrade that
 * changes it must be reviewed here.
 */
const UNROLLED = `	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
		pointLight = pointLights[ i ];
		getPointLightInfo( pointLight, geometryPosition, directLight );
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_POINT_LIGHT_SHADOWS ) && ( defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_BASIC ) )
		pointLightShadow = pointLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, pointLightShadow.shadowIntensity, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar ) : 1.0;
		#endif
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#pragma unroll_loop_end`;

/**
 * The same body compiled once. GLSL ES 3.00 indexes sampler arrays only by constants, so the cube shadow alone keeps an
 * unrolled ladder, which samples only the slot's own map.
 */
const ROLLED = `	for ( int ${POINT_SLOT} = 0; ${POINT_SLOT} < NUM_POINT_LIGHTS; ${POINT_SLOT} ++ ) {
		pointLight = pointLights[ ${POINT_SLOT} ];
		getPointLightInfo( pointLight, geometryPosition, directLight );
		${SLOT_TERMS}
		#if defined( USE_SHADOWMAP ) && ( NUM_POINT_LIGHT_SHADOWS > 0 ) && ( defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_BASIC ) )
		if ( ${POINT_SLOT} < NUM_POINT_LIGHT_SHADOWS && directLight.visible && receiveShadow ) {
			pointLightShadow = pointLightShadows[ ${POINT_SLOT} ];
			float pointShadow = 1.0;
			#pragma unroll_loop_start
			for ( int i = 0; i < NUM_POINT_LIGHT_SHADOWS; i ++ ) {
				if ( ${POINT_SLOT} == UNROLLED_LOOP_INDEX ) pointShadow = getPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, pointLightShadow.shadowIntensity, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar );
			}
			#pragma unroll_loop_end
			directLight.color *= pointShadow;
		}
		#endif
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}`;

/** Rolls the point lights of a `lights_fragment_begin` chunk; throws when three's section is not the one owned here. */
export const rollPointLights = (chunk: string): string => {
  if (!chunk.includes(UNROLLED)) {
    throw new Error('three changed its point-light loop; pointLightLoop.ts must take up the change before it rolls it');
  }
  return chunk.replace(UNROLLED, ROLLED);
};

/** Three's light chunk as every lit program compiles it, with whatever other global chunk edits are installed. */
export const litLights = (): string => rollPointLights(ShaderChunk.lights_fragment_begin);

/** Whether a fragment shader still has, or already expanded, the light chunk a point-slot term can join. */
export const hasPointLights = (fragmentShader: string): boolean =>
  fragmentShader.includes(LIGHTS_FRAGMENT_BEGIN) || fragmentShader.includes(SLOT_TERMS);

/**
 * Adds a term to each point light's direct colour, expanding the light chunk first if the shader still includes it.
 * Each term goes directly after the light's info, ahead of the terms added before it.
 */
export const withPointSlotTerm = (fragmentShader: string, term: string): string => {
  if (term.includes('UNROLLED_LOOP_INDEX')) {
    throw new Error(`a point-slot term reads ${POINT_SLOT}, not three's unrolled index`);
  }
  const expanded = fragmentShader.includes(LIGHTS_FRAGMENT_BEGIN)
    ? replaceHook(fragmentShader, LIGHTS_FRAGMENT_BEGIN, litLights())
    : fragmentShader;
  return replaceHook(expanded, SLOT_TERMS, `${SLOT_TERMS}\n${term}`);
};
