# Assembly controls

The assembly workspace uses the same validated document and undo/redo workflow as geometry editing. Assembly positions are local to the parent. Fixed mates express a part's pose relative to a sibling part.

## Motion

A slide has a local axis and minimum, maximum and current travel in document units. Edit the axis together with the travel fields, then apply. Removing a slide bakes its current travel into the part's position and preserves the world pose of its descendants.

A revolute joint has a local axis, local pivot, and minimum, maximum and current angles in degrees. Removing it bakes the current position and orientation into the part's local pose. A part cannot simultaneously have a slide, revolute joint and fixed mate. Invalid axes and out-of-range values are rejected.

## Clearance

Select two visible parts and optionally a minimum clearance in document units. Measurements use un-exploded solid geometry. For a motion check, select one relative motion axis; the remaining joints stay at their current positions.

The path check samples endpoints and subdivides intervals. Translation uses a travel bound; rotation uses an enclosing radius and angular travel bound. A result marked unresolved means the sample budget could not prove the complete path safe. A contact or interference result identifies a sampled position; it is not the exact first collision or the global minimum clearance.

## Configurations

Save the current assembly under a unique name. Apply a saved configuration to restore its assembly snapshot. Update replaces the selected snapshot after confirmation; rename changes only its name. Delete removes the saved configuration and leaves the current assembly unchanged. These edits participate in undo/redo. A confirmation started against an older document is rejected if the document changes before submission.

## Datum mates and mechanical couplings

Select the follower in Assembly and expand 幾何配合與耦合機構. For an unjointed part choose a sibling and enter local datum points and nonzero axes. Plane coincidence and signed distance align the normals and leave two translations and one rotation free. Concentric axes allow axial travel and twist. Angle holds the selected local point in place during adjustment and accepts 0–180 degrees. Reverse an axis to reverse its direction. One incoming relation is supported per part. Release preserves the solved pose before display explosion. Datums are entered numerically. Direct face picks and simultaneous multi-mate solving are outside this workflow.

For gears, add hinges to both parts and enter a signed output/input ratio. For screws and cams, use a hinge driver and a slide follower. Lead is travel per revolution. A harmonic cam uses half the lift times one minus the cosine of the input angle minus phase. Offsets are added to the output. For a path, select an unjointed follower and a slide driver. Enter 2–256 local XYZ points, one per line. Slide travel plus offset measures distance along the polyline, with orientation unchanged. Cycles and travel beyond the allowed range are rejected. Use static clearance checks for dependent parts. The single-axis path check is unavailable for these pairs.

## Parameter design table

Open 參數設計表, enter a unique name and edit the shared parameters or formulas. Optionally capture the assembly including suppression and explosion offsets. Save the row, then apply the saved specification to rebuild the model. Saving edits alone leaves the active geometry unchanged. Up to 50 rows can be stored. Applying a row without a snapshot keeps the current assembly. Delete removes the row only. Undo and redo include both table edits and applications.
