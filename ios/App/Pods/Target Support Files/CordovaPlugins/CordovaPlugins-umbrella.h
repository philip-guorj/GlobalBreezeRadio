#ifdef __OBJC__
#import <UIKit/UIKit.h>
#else
#ifndef FOUNDATION_EXPORT
#if defined(__cplusplus)
#define FOUNDATION_EXPORT extern "C"
#else
#define FOUNDATION_EXPORT extern
#endif
#endif
#endif

#import <CordovaPlugins/InAppPurchase.h>
#import <CordovaPlugins/SKProduct+LocalizedPrice.h>
#import <CordovaPlugins/SKProductDiscount+LocalizedPrice.h>

FOUNDATION_EXPORT double CordovaPluginsVersionNumber;
FOUNDATION_EXPORT const unsigned char CordovaPluginsVersionString[];

