/**
 * AviationCastImports.h
 *
 * Imports pure-ObjC classes from the Aviation pod into the AviationCast
 * module. Swift here can then use AviationEngineRegistry and conform to
 * AviationPlaybackOutput without `import Aviation`, which fails because the
 * Aviation umbrella header includes C++ .hpp files.
 *
 * CocoaPods auto-includes this header in the AviationCast umbrella header
 * because it is listed in source_files and this pod has DEFINES_MODULE = YES.
 */

#import <Aviation/AviationEngineRegistry.h>
