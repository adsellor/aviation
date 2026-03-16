/**
 * AviationIMAImports.h
 *
 * This header imports pure-ObjC classes from the Aviation pod into the
 * AviationIMA module. Swift code in this pod can then use
 * AviationEngineRegistry without `import Aviation` (which fails because
 * the Aviation umbrella header includes C++ .hpp files).
 *
 * CocoaPods auto-includes this header in the AviationIMA umbrella
 * header because it is listed in source_files and is an ObjC header
 * within a pod that has DEFINES_MODULE = YES.
 */

#import <Aviation/AviationEngineRegistry.h>
