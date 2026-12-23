**A landing runs the test suite once.** The merge check takes its tests from the green CI run on the same commit instead of running them again, and refuses by name when that run is missing or red.
