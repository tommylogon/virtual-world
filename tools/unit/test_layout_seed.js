// Unit tests for unpainted world outlier coordinate guard in GraphLayoutEngine.paintedFrame / seedFor

test('paintedFrame computes area-anchored frame on unpainted worlds and rejects extreme outliers', () => {
    const LE = window.GraphLayoutEngine;
    assertTrue(!!LE, 'GraphLayoutEngine loaded');

    const nodes = {
        area_foyer: { id: 'area_foyer', type: 'area', name: 'foyer', properties: { x: 120, y: 200 } },
        area_kitchen: { id: 'area_kitchen', type: 'area', name: 'kitchen', properties: { x: 120, y: 80 } },
        area_garden: { id: 'area_garden', type: 'area', name: 'garden', properties: { x: 40, y: 360 } },
        area_library: { id: 'area_library', type: 'area', name: 'library', properties: { x: 280, y: 200 } },
        way_kitchen_garden_door: { id: 'way_kitchen_garden_door', type: 'way', name: 'kitchen-garden_door', properties: { x: 68418.8, y: 53321.4 } },
        item_sarcophagus: { id: 'item_sarcophagus', type: 'item', name: 'sarcophagus', properties: { x: 4916.3, y: 6061.6 } },
        item_near_foyer: { id: 'item_near_foyer', type: 'item', name: 'lamp', properties: { x: 150, y: 210 } },
    };

    const frame = LE.paintedFrame(nodes);
    assertTrue(!!frame, 'frame computed for unpainted areas');
    assertEq(frame.minX, 40, 'minX from areas');
    assertEq(frame.maxX, 280, 'maxX from areas');

    assertEq(LE.seedFor(nodes.way_kitchen_garden_door, frame), null, '68k outlier way rejected');
    assertEq(LE.seedFor(nodes.item_sarcophagus, frame), null, 'stale 5000px item rejected');
    assertEq(LE.seedFor(nodes.item_near_foyer, frame), { x: 150, y: 210 }, 'in-frame item preserved');
});
