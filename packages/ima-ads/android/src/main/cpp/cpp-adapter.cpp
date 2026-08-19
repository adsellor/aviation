#include <jni.h>

#include "AviationIMAOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return margelo::nitro::aviation::ima::initialize(vm);
}
