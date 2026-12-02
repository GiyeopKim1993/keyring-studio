#!/usr/bin/env python3
"""Run the illupdf keyring engine over scripts/oracle-fixtures.js fixtures.

Usage:
    node scripts/oracle-fixtures.js > /tmp/kr-fixtures.json
    PYTHONPATH=~/reference/illupdf/src \
        python3 scripts/oracle-run.py /tmp/kr-fixtures.json /tmp/kr-oracle.json

Fixtures arrive in millimetres, mask space (Y DOWN). illupdf works in points,
Y UP, so every loop is mapped (x, y) -> (mm_to_pt(x), mm_to_pt(-y)) and the
results are mapped back. The preprocessing replicates converting/engine/
pipeline.py exactly: area filter (>= 2 mm^2) -> build_base_outline_path ->
0.1 mm open -> 0.1 mm close -> +5 mm expand -> -3 mm shrink -> balance.
"""
import json
import sys

from illupdf.converting.engine.keyring.reinforcement import build_base_outline_path
from illupdf.converting.engine.keyring.balance import build_keyring_balance
from illupdf.converting.engine.geometry.clipping import cleanup_tiny_protrusions
from illupdf.converting.engine.geometry.clipping import offset_paths
from illupdf.converting.engine.geometry.polygons import (
    keep_largest_path_only, signed_path_area, geometry_bounds,
    polygon_area_and_centroid,
)
from illupdf.converting.engine.units import mm_to_pt, pt_to_mm

ONE_MM_PT2 = mm_to_pt(1.0) ** 2


def to_pt_yup(loop):
    return [(mm_to_pt(x), mm_to_pt(-y)) for x, y in loop]


def run_fixture(fx):
    contours = [to_pt_yup(c) for c in fx['contours']]
    contours = [p for p in contours if abs(signed_path_area(p)) / ONE_MM_PT2 >= 2.0]
    if not contours:
        raise RuntimeError('no significant outline islands after area filtering')
    base = build_base_outline_path(contours)
    r = mm_to_pt(0.1)
    opened_shrunk = keep_largest_path_only(offset_paths([base], -r))
    if opened_shrunk:
        opened_expanded = keep_largest_path_only(offset_paths(opened_shrunk, r))
        if opened_expanded:
            base = opened_expanded[0]
    closed_expanded = keep_largest_path_only(offset_paths([base], r))
    if closed_expanded:
        closed_shrunk = keep_largest_path_only(offset_paths(closed_expanded, -r))
        if closed_shrunk:
            base = closed_shrunk[0]
    expanded = keep_largest_path_only(offset_paths([base], mm_to_pt(5.0)))
    outer = keep_largest_path_only(offset_paths(expanded, -mm_to_pt(3.0)))
    if not outer:
        raise RuntimeError('outline layer generation produced an empty result')
    res = build_keyring_balance(outer[0])
    final_outer_pt = res.outer_path_pt
    # pipeline.py: cleanup_tiny_protrusions(0.2 mm) on the final cutline when
    # its long side is at least 20 mm.
    b_raw = geometry_bounds(paths_groups=([final_outer_pt],))
    long_side_mm = max(pt_to_mm(b_raw[2] - b_raw[0]), pt_to_mm(b_raw[3] - b_raw[1]))
    cleanup_applied = False
    if long_side_mm >= 20.0:
        cleaned = cleanup_tiny_protrusions([final_outer_pt], opening_gap_mm=0.2)
        if cleaned:
            final_outer_pt = cleaned[0]
            cleanup_applied = True
    area_mm2, _ = polygon_area_and_centroid(final_outer_pt)
    b = geometry_bounds(paths_groups=([final_outer_pt],))
    return {
        'holeMm': [pt_to_mm(res.hole_center_pt[0]), -pt_to_mm(res.hole_center_pt[1])],
        'thetaRad': res.theta_rad,
        'iterations': res.iterations,
        'outerAreaMm2': area_mm2 / ONE_MM_PT2,
        'bboxMm': [pt_to_mm(b[0]), -pt_to_mm(b[3]), pt_to_mm(b[2]), -pt_to_mm(b[1])],
        'outerPoints': len(final_outer_pt),
        'rawOuterPoints': len(res.outer_path_pt),
        'cleanupApplied': cleanup_applied,
    }


def main():
    fixtures = json.load(open(sys.argv[1], encoding='utf-8'))
    out = {}
    for fx in fixtures:
        out[fx['name']] = run_fixture(fx)
        print(f"oracle: {fx['name']}: hole={out[fx['name']]['holeMm']} "
              f"theta={out[fx['name']]['thetaRad']:.6f} iters={out[fx['name']]['iterations']}",
              file=sys.stderr)
    json.dump(out, open(sys.argv[2], 'w', encoding='utf-8'), indent=1)
    print(f'written {sys.argv[2]}', file=sys.stderr)


if __name__ == '__main__':
    main()
